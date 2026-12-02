'use client'

import { useState } from 'react'

interface BotMessage {
  role: 'assistant'
  answer?: string
  sql_query?: string | null
  results?: Record<string, unknown>[] | null
  loading?: boolean
  /** Langfuse trace id of this answer; present only when tracing is enabled. */
  trace_id?: string
  /** For follow-ups: how the agent understood the question in context. */
  standalone_question?: string
  /** Request failed (network/server error); excluded from conversation memory. */
  failed?: boolean
}

interface UserMessage {
  role: 'user'
  content: string
}

export type ChatMessage = (BotMessage | UserMessage) & { id: string }

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`w-3.5 h-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  )
}

function CodeIcon() {
  return (
    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  )
}

function ResultsTable({ results }: { results: Record<string, unknown>[] }) {
  if (!results.length) {
    return <p className="text-sm text-gray-600 italic">No rows returned.</p>
  }
  const keys = Object.keys(results[0])
  const shown = results.slice(0, 20)

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr>
            {keys.map(k => (
              <th
                key={k}
                className="text-left px-3 py-2 font-mono font-semibold text-gray-500 whitespace-nowrap border-b"
                style={{ borderColor: 'rgba(255,255,255,0.06)' }}
              >
                {k}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, i) => (
            <tr
              key={i}
              className="hover:bg-white/[0.02] transition-colors"
              style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}
            >
              {keys.map(k => (
                <td key={k} className="px-3 py-2 text-gray-300 whitespace-nowrap font-mono">
                  {String(row[k] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {results.length > 20 && (
        <p className="text-xs text-gray-600 px-3 pt-2">
          Showing 20 of {results.length} rows
        </p>
      )}
    </div>
  )
}

function ThumbIcon({ down }: { down?: boolean }) {
  return (
    <svg
      className={`w-3.5 h-3.5 ${down ? 'rotate-180' : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </svg>
  )
}

type Vote = 'up' | 'down'

/**
 * 👍 / 👎 under an answer, sent to /api/feedback as a Langfuse score on the
 * answer's trace. 👎 is recorded immediately; the optional comment box that
 * opens afterwards updates the same score.
 */
function Feedback({ traceId }: { traceId: string }) {
  const [vote, setVote] = useState<Vote | null>(null)
  const [timestamp, setTimestamp] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [commentSent, setCommentSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  async function send(value: 0 | 1, extra?: { comment: string; timestamp: string }) {
    setBusy(true)
    setError(false)
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ traceId, value, ...extra }),
      })
      if (!res.ok) throw new Error(String(res.status))
      const data = (await res.json()) as { timestamp?: string }
      return data.timestamp ?? null
    } catch {
      setError(true)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  async function choose(v: Vote) {
    if (vote || busy) return
    const ts = await send(v === 'up' ? 1 : 0)
    if (ts !== undefined) {
      setVote(v)
      setTimestamp(ts)
    }
  }

  async function sendComment() {
    if (!comment.trim() || !timestamp || busy) return
    const ts = await send(0, { comment: comment.trim(), timestamp })
    if (ts !== undefined) setCommentSent(true)
  }

  const btn =
    'w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:cursor-default'

  return (
    <div className="px-4 py-2.5" style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
      <div className="flex items-center gap-2 text-xs text-gray-500">
        {!vote && <span>Was this helpful?</span>}
        {vote === 'up' && <span>Thanks for the feedback!</span>}
        {vote === 'down' && <span>{commentSent ? 'Thanks — that helps us improve.' : 'Thanks. What went wrong?'}</span>}
        <div className="flex items-center gap-1 ml-auto">
          <button
            type="button"
            aria-label="Helpful"
            title="Helpful"
            onClick={() => void choose('up')}
            disabled={!!vote || busy}
            className={`${btn} ${vote === 'up' ? 'text-green-500 bg-green-500/10' : 'text-gray-500 hover:text-gray-300 hover:bg-white/5'} ${vote === 'down' ? 'opacity-30' : ''}`}
          >
            <ThumbIcon />
          </button>
          <button
            type="button"
            aria-label="Not helpful"
            title="Not helpful"
            onClick={() => void choose('down')}
            disabled={!!vote || busy}
            className={`${btn} ${vote === 'down' ? 'text-red-500 bg-red-500/10' : 'text-gray-500 hover:text-gray-300 hover:bg-white/5'} ${vote === 'up' ? 'opacity-30' : ''}`}
          >
            <ThumbIcon down />
          </button>
        </div>
      </div>

      {vote === 'down' && !commentSent && (
        <div className="mt-2 flex gap-2 items-end">
          <textarea
            rows={2}
            maxLength={1000}
            value={comment}
            onChange={e => setComment(e.target.value)}
            placeholder="Optional: e.g. wrong year, wrong district, the number looks off…"
            className="flex-1 resize-none rounded-md bg-white/[0.03] px-3 py-2 text-xs text-gray-200 placeholder-gray-600 focus:outline-none"
            style={{ border: '1px solid rgba(255,255,255,0.08)' }}
          />
          <button
            type="button"
            onClick={() => void sendComment()}
            disabled={!comment.trim() || busy}
            className="text-xs px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            Send
          </button>
        </div>
      )}

      {error && <p className="mt-1.5 text-xs text-red-400">Couldn&apos;t send feedback. Please try again.</p>}
    </div>
  )
}

function LoadingDots() {
  return (
    <div className="flex items-center gap-1.5 py-1">
      {[0, 150, 300].map(delay => (
        <span
          key={delay}
          className="w-1.5 h-1.5 rounded-full bg-red-600 animate-bounce"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  )
}

export default function Message({ message }: { message: ChatMessage }) {
  const [showSQL, setShowSQL] = useState(false)

  if (message.role === 'user') {
    return (
      <div className="flex justify-end msg-enter">
        <div
          className="max-w-[75%] rounded-2xl rounded-tr-sm px-4 py-3"
          style={{
            background: 'rgba(220, 38, 38, 0.12)',
            border: '1px solid rgba(220, 38, 38, 0.2)',
          }}
        >
          <p className="text-gray-100 text-sm leading-relaxed">{message.content}</p>
        </div>
      </div>
    )
  }

  // Assistant bubble
  const bot = message as BotMessage & { id: string }
  const hasSql = !!bot.sql_query

  return (
    <div className="flex justify-start msg-enter">
      <div
        className="max-w-[85%] rounded-2xl rounded-tl-sm overflow-hidden"
        style={{
          background: 'rgba(255,255,255,0.03)',
          border: '1px solid rgba(255,255,255,0.07)',
        }}
      >
        {/* Answer — always visible */}
        <div className="px-4 py-3">
          {bot.loading ? (
            <LoadingDots />
          ) : (
            <>
              {bot.standalone_question && (
                <p className="text-xs text-gray-500 mb-2 italic">
                  Interpreted as: {bot.standalone_question}
                </p>
              )}
              <p className="text-gray-200 text-sm leading-relaxed whitespace-pre-wrap">
                {bot.answer}
              </p>
            </>
          )}
        </div>

        {/* SQL toggle — only shown if there's a query */}
        {!bot.loading && hasSql && (
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
            <button
              onClick={() => setShowSQL(v => !v)}
              className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-gray-500 hover:text-gray-300 transition-colors group"
            >
              <span className="flex items-center gap-2">
                <CodeIcon />
                <span className="font-mono tracking-wide">
                  {showSQL ? 'Hide' : 'Show'} SQL query &amp; results
                </span>
              </span>
              <ChevronIcon open={showSQL} />
            </button>

            {showSQL && (
              <div style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                {/* SQL block */}
                <div className="p-4" style={{ background: 'var(--code)' }}>
                  <p className="text-[10px] font-mono font-semibold text-gray-600 tracking-widest mb-2 uppercase">
                    SQL Query
                  </p>
                  <pre className="text-xs font-mono text-gray-300 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                    {bot.sql_query}
                  </pre>
                </div>

                {/* Results table */}
                {bot.results != null && (
                  <div className="p-4" style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                    <p className="text-[10px] font-mono font-semibold text-gray-600 tracking-widest mb-3 uppercase">
                      Results - {bot.results.length} row{bot.results.length !== 1 ? 's' : ''}
                    </p>
                    <ResultsTable results={bot.results} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Feedback: only when the answer has a Langfuse trace to attach it to */}
        {!bot.loading && bot.trace_id && <Feedback traceId={bot.trace_id} />}
      </div>
    </div>
  )
}
