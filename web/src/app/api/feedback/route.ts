import { NextRequest, NextResponse } from 'next/server'
import { errorMessage, getLangfuseClient, isTraceId } from '@/lib/langfuse'

// Stores a user's 👍/👎 (and optional comment) as a Langfuse score on the
// trace of the answer they rated.
//
//   POST /api/feedback  { traceId, value: 1 | 0, comment?, timestamp? }
//
// Each trace has one feedback score: its id is derived from the trace id. A
// later request with the same id and timestamp (e.g. adding a comment after a
// 👎) updates that score rather than creating a second one.

const SCORE_NAME = 'user_feedback'
const MAX_COMMENT = 1000

// Simple per-IP rate limit (single server process): 30 requests per minute.
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 30
const hits = new Map<string, { count: number; resetAt: number }>()

function rateLimited(ip: string): boolean {
  const now = Date.now()
  const entry = hits.get(ip)
  if (!entry || entry.resetAt < now) {
    if (hits.size > 10_000) hits.clear() // bound memory
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS })
    return false
  }
  entry.count++
  return entry.count > MAX_PER_WINDOW
}

export async function POST(req: NextRequest) {
  const langfuse = getLangfuseClient()
  if (!langfuse) {
    return NextResponse.json({ error: 'Feedback is not enabled.' }, { status: 503 })
  }

  const ip =
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  if (rateLimited(ip)) {
    return NextResponse.json({ error: 'Too many requests.' }, { status: 429 })
  }

  let body: { traceId?: unknown; value?: unknown; comment?: unknown; timestamp?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const { traceId, value } = body
  if (!isTraceId(traceId)) {
    return NextResponse.json({ error: 'Invalid traceId.' }, { status: 400 })
  }
  if (value !== 0 && value !== 1) {
    return NextResponse.json({ error: 'value must be 1 (helpful) or 0 (not helpful).' }, { status: 400 })
  }
  const comment =
    typeof body.comment === 'string' && body.comment.trim()
      ? body.comment.trim().slice(0, MAX_COMMENT)
      : undefined
  // Reuse the first submission's timestamp so an update replaces the same score.
  const timestamp =
    typeof body.timestamp === 'string' && !Number.isNaN(Date.parse(body.timestamp))
      ? new Date(body.timestamp).toISOString()
      : new Date().toISOString()

  try {
    langfuse.score.create({
      id: `${traceId}-${SCORE_NAME}`,
      traceId,
      name: SCORE_NAME,
      value,
      dataType: 'BOOLEAN',
      comment,
      timestamp,
      environment: process.env.LANGFUSE_TRACING_ENVIRONMENT,
    })
    await langfuse.score.flush()
  } catch (e) {
    console.error('[feedback] failed to record score:', errorMessage(e))
    return NextResponse.json({ error: 'Could not record feedback.' }, { status: 502 })
  }

  return NextResponse.json({ ok: true, timestamp })
}
