import { NextRequest, NextResponse } from 'next/server'
import Groq from 'groq-sdk'
import { Pool } from 'pg'
import { ROOT_CONTEXT, context } from '@opentelemetry/api'
import { getActiveTraceId, propagateAttributes, startActiveObservation } from '@langfuse/tracing'
import { cleanClientId, errorMessage, tracingEnabled } from '@/lib/langfuse'
import { type HistoryTurn, formatHistory, parseHistory } from '@/lib/history'

// ── Tracing ───────────────────────────────────────────────────────────────────
// Each request becomes one Langfuse trace ("chat") with one child observation
// per pipeline step. LLM calls are recorded as generations (model, prompt,
// output, token usage). When Langfuse keys are not set, nothing is exported
// and these wrappers simply run the wrapped code.

type LLMMessage = { role: 'system' | 'user'; content: string }

/** Anything with a Langfuse-style update() that accepts a level and status message. */
type Updatable = { update(attrs: { level?: 'WARNING' | 'ERROR'; statusMessage?: string }): unknown }

/** Run fn; if it throws, mark the observation as ERROR before rethrowing. */
async function markErrors<T>(obs: Updatable, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    obs.update({ level: 'ERROR', statusMessage: errorMessage(e) })
    throw e
  }
}

/** One traced Groq chat completion. Returns the message text. */
function llm(
  name: string,
  messages: LLMMessage[],
  temperature: number,
  metadata?: Record<string, unknown>,
): Promise<string> {
  return startActiveObservation(
    name,
    gen =>
      markErrors(gen, async () => {
        gen.update({ model: MODEL, modelParameters: { temperature }, input: messages, metadata })
        const res = await getGroq().chat.completions.create({ model: MODEL, temperature, messages })
        const content = res.choices[0]?.message?.content ?? ''
        const u = res.usage
        gen.update({
          output: content,
          usageDetails: u
            ? { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, total: u.total_tokens ?? 0 }
            : undefined,
        })
        return content
      }),
    { asType: 'generation' },
  )
}

// ── Singletons (reused across warm serverless invocations) ────────────────────

let groqClient: Groq | null = null
function getGroq(): Groq {
  if (!groqClient) groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
  return groqClient
}

let pgPool: Pool | null = null
function getPool(): Pool {
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      max: 3,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 5000,
    })
  }
  return pgPool
}

const MODEL = process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b'

// ── Relevance checker (mirrors Python agent) ──────────────────────────────────

const ACTION_VERBS = [
  'how many', 'how often', 'what are the', 'what is the', 'what percentage',
  'list', 'show', 'find', 'get', 'count', 'total', 'sum', 'average',
  'top', 'most', 'least', 'rank', 'filter', 'between', 'after', 'before',
  'during', 'in the year', 'which', 'for each', 'compare', 'distribution',
  'percentage', 'median', 'calculate', 'identify', 'breakdown',
]

const DATA_WORDS = [
  'crime', 'chicago', 'crimes', 'report', 'reported', 'database',
  'table', 'records', 'data', 'district', 'year', 'date', 'type',
  'arrest', 'victim', 'incidents', 'cases', 'statistics',
  'breakdown', 'distribution',
]

const IRRELEVANT_PATTERNS = [
  /what\s+is\s+\d+\s*[\+\-\*/]\s*\d+/,
  /what is the meaning/,
  /^what is\s+\w+\s*\?*\s*$/,
  /^define\s+/,
  /^explain\s+/,
  /^tell me about\s+/,
  /who (are|is|was|were)/,
  /when (are|is|was|were)/,
  /why (are|is|was|were)/,
]

function isRelevant(question: string): boolean {
  const q = question.toLowerCase().trim()
  for (const p of IRRELEVANT_PATTERNS) if (p.test(q)) return false
  return ACTION_VERBS.some(v => q.includes(v)) && DATA_WORDS.some(w => q.includes(w))
}

// ── Schema fetcher ────────────────────────────────────────────────────────────

async function fetchSchema(): Promise<string> {
  const client = await getPool().connect()
  try {
    const { rows } = await client.query(`
      SELECT table_name, column_name, data_type, character_maximum_length
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `)
    const tables: Record<string, string[]> = {}
    for (const r of rows) {
      if (!tables[r.table_name]) tables[r.table_name] = []
      const type = r.character_maximum_length
        ? `${r.data_type}(${r.character_maximum_length})`
        : r.data_type
      tables[r.table_name].push(`  "${r.column_name}" ${type}`)
    }
    return Object.entries(tables)
      .map(([t, cols]) => `CREATE TABLE ${t} (\n${cols.join(',\n')}\n)`)
      .join('\n\n')
  } finally {
    client.release()
  }
}

// ── SQL generator ─────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are a PostgreSQL expert. Write a precise SELECT query for the question.
Use only column names that exist in the provided schema.
Never modify data (no INSERT / UPDATE / DELETE / DROP).

=== DATABASE RELATIONSHIPS ===
The crime_incidents table stores location as numeric codes:
  crime_incidents."DISTRICT"       (integer) → district_names."district_id"
  crime_incidents."COMMUNITY_AREA" (integer) → community_area_names."community_area_id"
  crime_incidents."WARD"           (integer) → ward_names."ward_id"

Lookup tables:
  district_names      : "district_id" (int PK), "district_name" (text)
  community_area_names: "community_area_id" (int PK), "community_area_name" (text)
  ward_names          : "ward_id" (int PK), "ward_name" (text)

=== CRITICAL RULES ===
1. QUOTING IDENTIFIERS: Enclose ALL column and table names in double quotes:
     "YEAR", "DISTRICT", "CRIME_TYPE", "crime_incidents", "district_names"

2. QUOTING STRING VALUES: ALWAYS use single quotes for string/text values:
     WHERE "CRIME_TYPE" = 'THEFT'      ← CORRECT
     WHERE "CRIME_TYPE" = "THEFT"      ← WRONG (double quotes = column name, not a value)
   Numeric values need no quotes: WHERE "YEAR" = 2020

3. RESOLVING LOCATION NAMES — most important rule:
   When the user mentions a district, community area, or ward BY NAME (e.g. "Central",
   "Lincoln Park", "Austin"), you MUST join with the lookup table and filter by name.
   NEVER hardcode numeric IDs or guess them.

   CORRECT example for "central district":
     SELECT COUNT(*) FROM "crime_incidents" ci
     JOIN "district_names" dn ON ci."DISTRICT" = dn."district_id"
     WHERE dn."district_name" ILIKE 'Central'
       AND ci."YEAR" = 2020;

   WRONG example:
     WHERE "DISTRICT" = '001'   ← hardcoded code, wrong

4. Use ILIKE for name matching so capitalisation does not matter.
5. Do NOT add a LIMIT clause unless the question explicitly asks for top-N or a specific number.
6. Use CTEs (WITH clauses) for multi-step aggregations or window function pipelines.
7. For percentage calculations use: ROUND(100.0 * numerator / NULLIF(denominator, 0), 2).
8. Return ONLY the SQL query — no explanations, no markdown fences.
9. Always write a SQL query for the user question and get the result from database.
10. If the question cannot be answered with SELECT, respond with exactly: INVALID_REQUEST`

async function generateSQL(
  question: string,
  schema: string,
  attempt: number,
  history: HistoryTurn[],
  lastError?: string,
): Promise<string | null> {
  let userContent = `Schema:\n${schema}\n\n`
  // Earlier SQL in this conversation lets follow-ups like "now by month" or
  // "only arrests" modify the previous query instead of starting over.
  const withSql = history.filter(t => t.sql)
  if (withSql.length) {
    userContent +=
      `Earlier questions in this conversation and the SQL that answered them (oldest first). ` +
      `If the question builds on one of them, start from that query and change only what the question asks:\n\n` +
      `${formatHistory(withSql, { includeResults: false })}\n\n`
  }
  userContent += `Question: ${question}`
  if (lastError) {
    userContent += `\n\nPrevious query failed validation with this error:\n${lastError}\nPlease fix the query.`
  }
  const content = await llm(
    'generate-sql',
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    0,
    { attempt, isRetry: attempt > 1 },
  )
  let sql = content.trim()
  if (sql.includes('INVALID_REQUEST')) return null
  sql = sql.replace(/^```(?:sql)?\n?|```\s*$/gi, '').trim()
  return sql || null
}

// ── SQL validator ─────────────────────────────────────────────────────────────

function validateSQL(sql: string, attempt: number): Promise<{ valid: boolean; error?: string }> {
  return startActiveObservation(
    'validate-sql',
    async obs => {
      obs.update({ input: { sql }, metadata: { attempt } })
      let result: { valid: boolean; error?: string }
      if (/\b(UPDATE|DELETE|DROP|INSERT|ALTER)\b/i.test(sql)) {
        result = { valid: false, error: 'DML statement detected' }
      } else {
        const client = await getPool().connect()
        try {
          await client.query(`EXPLAIN ${sql}`)
          result = { valid: true }
        } catch (e) {
          result = { valid: false, error: errorMessage(e) }
        } finally {
          client.release()
        }
      }
      obs.update({
        output: result,
        ...(result.valid ? {} : { level: 'WARNING' as const, statusMessage: result.error }),
      })
      return result
    },
    { asType: 'guardrail' },
  )
}

// ── Query runner ──────────────────────────────────────────────────────────────

function runQuery(sql: string): Promise<Record<string, unknown>[]> {
  return startActiveObservation(
    'run-query',
    obs =>
      markErrors(obs, async () => {
        obs.update({ input: { sql } })
        const client = await getPool().connect()
        try {
          const { rows } = await client.query(sql)
          // Record the row count and a small sample, not the whole result set.
          obs.update({ output: { rowCount: rows.length, sample: rows.slice(0, 10) } })
          return rows
        } finally {
          client.release()
        }
      }),
    { asType: 'tool' },
  )
}

// ── Answer synthesizer ────────────────────────────────────────────────────────

async function synthesizeAnswer(
  question: string,
  results: Record<string, unknown>[],
): Promise<string> {
  const sample = JSON.stringify(results.slice(0, 10), null, 2)
  const content = await llm(
    'synthesize-answer',
    [
      {
        role: 'system',
        content:
          'You are a data analyst. Give a clear, concise natural-language summary of the SQL query results. Be direct and informative.',
      },
      {
        role: 'user',
        content: `Question: ${question}\n\nSQL Results (${results.length} rows total):\n${sample}\n\nSummarise.`,
      },
    ],
    0.3,
  )
  return content || 'No summary available.'
}

// ── Follow-up rewriting (conversation memory) ────────────────────────────────

const CONTEXTUALIZE_PROMPT = `You rewrite follow-up messages in a conversation about Chicago crime data into standalone questions.

Given the conversation so far and the user's latest message, rewrite the latest message so it can be understood on its own, without the conversation. Resolve references such as "it", "that", "those", "the same", "what about 2022?", "by month", "only arrests", "the first one" using the earlier questions, SQL and answers.

Rules:
- Keep every filter from the earlier question that still applies (crime type, district / community area / ward, year, arrest status, ...) unless the user changes or removes it.
- If the latest message is already a standalone question, or is unrelated to the conversation, return it unchanged.
- Do not answer the question. Do not add conditions the user did not ask for or imply.
- Return ONLY the rewritten question on a single line, with no quotes, labels or explanation.`

/**
 * Turn a follow-up ("what about 2022?") into a standalone question using the
 * conversation history, so the rest of the pipeline (relevance check, SQL
 * generation) sees a complete question. Only called when there is history.
 */
async function contextualizeQuestion(question: string, history: HistoryTurn[]): Promise<string> {
  const content = await llm(
    'contextualize-question',
    [
      { role: 'system', content: CONTEXTUALIZE_PROMPT },
      {
        role: 'user',
        content:
          `Conversation so far (oldest first):\n\n${formatHistory(history, { includeResults: true })}\n\n` +
          `Latest message: ${question}\n\nStandalone question:`,
      },
    ],
    0,
    { historyTurns: history.length },
  )
  const rewritten = (content.split('\n').find(l => l.trim()) ?? '')
    .trim()
    .replace(/^(standalone question|question)\s*:\s*/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim()
    .slice(0, 500)
  return rewritten || question
}

async function irrelevantResponse(question: string): Promise<string> {
  const content = await llm(
    'off-topic-reply',
    [
      {
        role: 'system',
        content:
          "You are a helpful assistant focused on Chicago crime data analysis. The user's question is not related to the database or data analysis. Politely explain that their question is outside your scope. Be concise but friendly.",
      },
      { role: 'user', content: `User question: ${question}` },
    ],
    0.3,
  )
  return content || 'I can only answer questions about Chicago crime data.'
}

// ── Pipeline ──────────────────────────────────────────────────────────────────

/**
 * How a request ended. Recorded on the trace so failures can be filtered in Langfuse:
 *   answered      SQL ran and the answer was summarized
 *   off_topic     the relevance check rejected the question
 *   no_valid_sql  no SQL passed validation within 3 attempts (or the model returned INVALID_REQUEST)
 *   query_error   validated SQL failed when executed
 *   db_unavailable the schema could not be fetched
 *   error         unexpected exception
 */
type Outcome = 'answered' | 'off_topic' | 'no_valid_sql' | 'query_error' | 'db_unavailable' | 'error'

type PipelineResult = {
  outcome: Outcome
  status: number
  body: Record<string, unknown>
  attempts: number
  rowCount?: number
  /** Set when a follow-up was rewritten into a different standalone question. */
  standaloneQuestion?: string
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

async function runPipeline(originalQuestion: string, history: HistoryTurn[]): Promise<PipelineResult> {
  // Follow-ups are rewritten into standalone questions first, so every later
  // step works on a complete question. The first turn of a conversation skips
  // this (no extra LLM call). If rewriting fails, fall back to the original.
  let question = originalQuestion
  if (history.length) {
    try {
      question = await contextualizeQuestion(originalQuestion, history)
    } catch (e) {
      console.error('[chat] contextualize failed, using original question:', errorMessage(e))
    }
  }
  const standaloneQuestion = normalize(question) !== normalize(originalQuestion) ? question : undefined
  const withStandalone = (r: PipelineResult): PipelineResult =>
    standaloneQuestion
      ? { ...r, standaloneQuestion, body: { ...r.body, standalone_question: standaloneQuestion } }
      : r

  return withStandalone(await answerQuestion(question, originalQuestion, history))
}

async function answerQuestion(
  question: string,
  originalQuestion: string,
  history: HistoryTurn[],
): Promise<PipelineResult> {
  const relevant = await startActiveObservation(
    'relevance-check',
    async obs => {
      const ok = isRelevant(question)
      obs.update({ input: { question }, output: { relevant: ok } })
      return ok
    },
    { asType: 'guardrail' },
  )

  if (!relevant) {
    const answer = await irrelevantResponse(originalQuestion)
    return { outcome: 'off_topic', status: 200, attempts: 0, body: { answer, sql_query: null, results: null } }
  }

  let schema: string
  try {
    schema = await startActiveObservation(
      'fetch-schema',
      obs =>
        markErrors(obs, async () => {
          const s = await fetchSchema()
          const tables = Array.from(s.matchAll(/CREATE TABLE (\S+)/g), m => m[1])
          obs.update({ output: { tables, chars: s.length } })
          return s
        }),
      { asType: 'retriever' },
    )
  } catch {
    return {
      outcome: 'db_unavailable',
      status: 503,
      attempts: 0,
      body: { error: 'Database connection failed. Check your DATABASE_URL environment variable.' },
    }
  }

  // Generate + validate SQL with up to 3 attempts
  let sql: string | null = null
  let lastError: string | undefined
  let attempts = 0
  for (let attempt = 1; attempt <= 3 && !sql; attempt++) {
    attempts = attempt
    const candidate = await generateSQL(question, schema, attempt, history, lastError)
    if (!candidate) break
    const { valid, error } = await validateSQL(candidate, attempt)
    if (valid) {
      sql = candidate
    } else {
      lastError = error
    }
  }

  if (!sql) {
    return {
      outcome: 'no_valid_sql',
      status: 200,
      attempts,
      body: { answer: 'Unable to generate a valid SQL query after 3 attempts.', sql_query: null, results: null },
    }
  }

  let results: Record<string, unknown>[] = []
  try {
    results = await runQuery(sql)
  } catch (e: unknown) {
    return {
      outcome: 'query_error',
      status: 200,
      attempts,
      body: { answer: `Query ran but returned an error: ${errorMessage(e)}`, sql_query: sql, results: null },
    }
  }

  const answer = await synthesizeAnswer(question, results)
  return {
    outcome: 'answered',
    status: 200,
    attempts,
    rowCount: results.length,
    body: { answer, sql_query: sql, results },
  }
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  let body: { question?: unknown; sessionId?: unknown; userId?: unknown; history?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const question = typeof body.question === 'string' ? body.question : ''
  if (!question.trim()) {
    return NextResponse.json({ error: 'Question is required.' }, { status: 400 })
  }
  // Earlier turns of this conversation, held by the browser (untrusted: capped and validated)
  const history = parseHistory(body.history)

  // Start from an empty context so this request is its own trace root
  // instead of a child of Next.js's internal request span.
  return context.with(ROOT_CONTEXT, () =>
    startActiveObservation(
      'chat',
      root =>
        propagateAttributes(
          {
            traceName: 'chat',
            userId: cleanClientId(body.userId),
            sessionId: cleanClientId(body.sessionId),
            metadata: { model: MODEL },
          },
          async () => {
            root.update({ input: { question, historyTurns: history.length } })
            const traceId = tracingEnabled ? getActiveTraceId() : undefined

            let result: PipelineResult
            try {
              result = await runPipeline(question, history)
            } catch (e: unknown) {
              const msg = errorMessage(e)
              console.error('[chat] error:', msg)
              result = {
                outcome: 'error',
                status: 500,
                attempts: 0,
                body: { error: 'Internal server error.', details: msg },
              }
            }

            const level =
              result.outcome === 'error' || result.outcome === 'db_unavailable'
                ? ('ERROR' as const)
                : result.outcome === 'no_valid_sql' || result.outcome === 'query_error'
                  ? ('WARNING' as const)
                  : undefined
            root.update({
              output: {
                answer: result.body.answer ?? result.body.error,
                standalone_question: result.standaloneQuestion ?? null,
                sql_query: result.body.sql_query ?? null,
                rowCount: result.rowCount ?? null,
              },
              metadata: {
                outcome: result.outcome,
                attempts: result.attempts,
                turn: history.length + 1,
                rewritten: Boolean(result.standaloneQuestion),
              },
              ...(level ? { level, statusMessage: result.outcome } : {}),
            })

            return NextResponse.json(
              { ...result.body, ...(traceId ? { trace_id: traceId } : {}) },
              { status: result.status },
            )
          },
        ),
      { asType: 'agent' },
    ),
  )
}
