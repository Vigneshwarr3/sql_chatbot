import { LangfuseClient } from '@langfuse/client'

/** True when Langfuse keys are configured (see src/instrumentation.ts). */
export const tracingEnabled = Boolean(
  process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY,
)

let client: LangfuseClient | null = null

/** Shared client for writing scores (user feedback). Null when tracing is off. */
export function getLangfuseClient(): LangfuseClient | null {
  if (!tracingEnabled) return null
  if (!client) client = new LangfuseClient()
  return client
}

/** An OpenTelemetry / Langfuse trace id: 32 lowercase hex chars, not all zeros. */
export function isTraceId(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) && !/^0+$/.test(v)
}

/**
 * Accept a client-generated id (anonymous user id, chat session id) only if it
 * looks like one: 8-64 chars of [A-Za-z0-9_-]. Anything else is dropped.
 */
export function cleanClientId(v: unknown): string | undefined {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : undefined
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
