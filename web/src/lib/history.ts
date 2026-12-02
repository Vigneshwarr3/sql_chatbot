// Conversation memory for follow-up questions.
//
// The browser holds the conversation, which starts fresh on every page load,
// and sends its most recent turns with each new question. The server stays
// stateless and treats this history as untrusted input: it is capped, trimmed
// and validated here, and SQL generated from it still goes through the usual
// validation (DML block + EXPLAIN).

/** One completed question/answer exchange. Shared by client and server. */
export type HistoryTurn = {
  question: string
  /** The question as the agent understood it (after follow-up rewriting). */
  standaloneQuestion?: string
  sql?: string
  answer?: string
  rowCount?: number
  /** JSON of the first few result rows, truncated. */
  resultPreview?: string
}

export const MAX_HISTORY_TURNS = 5

const LIMITS = { question: 500, standaloneQuestion: 500, sql: 2000, answer: 800, resultPreview: 800 }

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s ? s.slice(0, max) : undefined
}

/** Validate client-supplied history: keep the last MAX_HISTORY_TURNS well-formed turns. */
export function parseHistory(v: unknown): HistoryTurn[] {
  if (!Array.isArray(v)) return []
  const turns: HistoryTurn[] = []
  for (const t of v.slice(-MAX_HISTORY_TURNS)) {
    if (!t || typeof t !== 'object') continue
    const o = t as Record<string, unknown>
    const question = str(o.question, LIMITS.question)
    if (!question) continue
    turns.push({
      question,
      standaloneQuestion: str(o.standaloneQuestion, LIMITS.standaloneQuestion),
      sql: str(o.sql, LIMITS.sql),
      answer: str(o.answer, LIMITS.answer),
      rowCount:
        typeof o.rowCount === 'number' && Number.isFinite(o.rowCount) && o.rowCount >= 0
          ? Math.floor(o.rowCount)
          : undefined,
      resultPreview: str(o.resultPreview, LIMITS.resultPreview),
    })
  }
  return turns
}

/** Build a turn on the client from a finished exchange. */
export function toHistoryTurn(
  question: string,
  answer: {
    answer?: string
    sql_query?: string | null
    results?: Record<string, unknown>[] | null
    standalone_question?: string
  },
): HistoryTurn {
  return {
    question: question.slice(0, LIMITS.question),
    standaloneQuestion: answer.standalone_question?.slice(0, LIMITS.standaloneQuestion),
    sql: answer.sql_query?.slice(0, LIMITS.sql) ?? undefined,
    answer: answer.answer?.slice(0, LIMITS.answer),
    rowCount: answer.results ? answer.results.length : undefined,
    resultPreview: answer.results ? JSON.stringify(answer.results.slice(0, 5)).slice(0, LIMITS.resultPreview) : undefined,
  }
}

/** Render history as plain text for an LLM prompt, oldest first. */
export function formatHistory(turns: HistoryTurn[], opts: { includeResults: boolean }): string {
  return turns
    .map((t, i) => {
      const lines = [`Turn ${i + 1}`, `User asked: ${t.question}`]
      if (t.standaloneQuestion && t.standaloneQuestion !== t.question) lines.push(`Interpreted as: ${t.standaloneQuestion}`)
      if (t.sql) lines.push(`SQL used:\n${t.sql}`)
      if (opts.includeResults && t.rowCount !== undefined) lines.push(`Rows returned: ${t.rowCount}`)
      if (opts.includeResults && t.resultPreview) lines.push(`First rows: ${t.resultPreview}`)
      if (t.answer) lines.push(`Answer given: ${t.answer}`)
      return lines.join('\n')
    })
    .join('\n\n')
}
