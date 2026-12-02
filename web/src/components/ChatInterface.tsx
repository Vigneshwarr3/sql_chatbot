'use client'

import { useEffect, useRef, useState } from 'react'
import Message, { type ChatMessage } from './Message'
import { type HistoryTurn, MAX_HISTORY_TURNS, toHistoryTurn } from '@/lib/history'

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

// Anonymous, random per-browser id so Langfuse can count unique and returning
// users. Not tied to any personal data; clearing site data resets it.
const USER_ID_KEY = 'text2sql_anon_user_id'
function getAnonUserId(): string {
  try {
    let id = localStorage.getItem(USER_ID_KEY)
    if (!id) {
      id = uuid()
      localStorage.setItem(USER_ID_KEY, id)
    }
    return id
  } catch {
    return uuid() // storage blocked (e.g. private mode): fall back to a per-visit id
  }
}

/** The last few completed question → answer exchanges, oldest first. Failed requests are skipped. */
function buildHistory(messages: ChatMessage[]): HistoryTurn[] {
  const turns: HistoryTurn[] = []
  for (let i = 1; i < messages.length; i++) {
    const prev = messages[i - 1]
    const m = messages[i]
    if (m.role !== 'assistant' || m.loading || m.failed || !m.answer || prev.role !== 'user') continue
    turns.push(toHistoryTurn(prev.content, m))
  }
  return turns.slice(-MAX_HISTORY_TURNS)
}

const SUGGESTIONS = [
  'How many crimes were reported in 2023?',
  'What are the top 5 crime types?',
  'Which district has the most arrests?',
]

function SendIcon() {
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  )
}

export default function ChatInterface() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // One chat session per page visit; groups this conversation's traces in Langfuse.
  const sessionIdRef = useRef<string>(uuid())
  const userIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (messages.length === 0) return
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submit()
    }
  }

  async function submit() {
    const question = input.trim()
    if (!question || busy) return
    setInput('')

    const userId = uuid()
    const botId = uuid()
    // Conversation memory: send the last few completed exchanges so follow-ups
    // ("what about 2022?") can be understood. Lives only in this page; a reload
    // starts a fresh conversation.
    const history = buildHistory(messages)

    setMessages(prev => [
      ...prev,
      { id: userId, role: 'user', content: question },
      { id: botId, role: 'assistant', loading: true },
    ])
    setBusy(true)

    try {
      userIdRef.current ??= getAnonUserId()
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, sessionId: sessionIdRef.current, userId: userIdRef.current, history }),
      })
      const data = (await res.json()) as {
        answer?: string
        sql_query?: string | null
        results?: Record<string, unknown>[] | null
        error?: string
        trace_id?: string
        standalone_question?: string
      }

      setMessages(prev =>
        prev.map(m =>
          m.id === botId
            ? {
                id: botId,
                role: 'assistant' as const,
                loading: false,
                answer: data.answer ?? data.error ?? 'An unexpected error occurred.',
                sql_query: data.sql_query ?? null,
                results: data.results ?? null,
                trace_id: data.trace_id,
                standalone_question: data.standalone_question,
                failed: !res.ok || !data.answer,
              }
            : m,
        ),
      )
    } catch {
      setMessages(prev =>
        prev.map(m =>
          m.id === botId
            ? { id: botId, role: 'assistant' as const, loading: false, failed: true, answer: 'Network error - please try again.' }
            : m,
        ),
      )
    } finally {
      setBusy(false)
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }

  return (
    <div className="flex flex-col flex-1 h-full min-h-0">
      {/* Message list */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5 space-y-4">
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full gap-5 py-12 text-center">
            <p className="text-sm text-gray-600">Ask anything about Chicago crime data</p>
            <div className="flex flex-wrap gap-2 justify-center">
              {SUGGESTIONS.map(q => (
                <button
                  key={q}
                  onClick={() => { setInput(q); inputRef.current?.focus() }}
                  className="text-xs px-3 py-1.5 rounded-full text-gray-500 hover:text-gray-300 transition-colors"
                  style={{ border: '1px solid rgba(255,255,255,0.08)' }}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map(msg => (
          <Message key={msg.id} message={msg} />
        ))}

        <div ref={bottomRef} />
      </div>

      {/* Input bar */}
      <div
        className="px-4 py-3 flex gap-3 items-end"
        style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about Chicago crime data…"
          disabled={busy}
          className="flex-1 resize-none bg-transparent text-sm text-gray-200 placeholder-gray-600 focus:outline-none disabled:opacity-40 leading-relaxed py-1"
          style={{ maxHeight: '120px' }}
        />
        <button
          onClick={() => void submit()}
          disabled={!input.trim() || busy}
          className="flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <SendIcon />
        </button>
      </div>
    </div>
  )
}
