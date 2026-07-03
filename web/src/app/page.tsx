import ChatInterface from '@/components/ChatInterface'
import { getDatasetStats } from '@/lib/stats'

export const dynamic = 'force-dynamic'

function formatDate(date: Date) {
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export default async function Home() {
  const stats = await getDatasetStats().catch(() => null)
  const lastUpdated = stats ? formatDate(new Date(stats.lastIncidentDate)) : null

  return (
    <main
      className="min-h-[calc(100vh-4rem)] flex flex-col"
      style={{ background: 'var(--bg)' }}
    >
      {/* Subtle dot-grid texture */}
      <div
        className="fixed inset-0 pointer-events-none z-0"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.035) 1px, transparent 0)',
          backgroundSize: '32px 32px',
        }}
      />

      <div className="relative z-10 flex flex-col flex-1">
        {/* ── Hero ── */}
        <header className="text-center px-6 pt-14 pb-8 select-none">
          {/* Title */}
          <h1 className="font-black tracking-tighter leading-none mb-4">
            <span
              className="block text-white"
              style={{ fontSize: 'clamp(3.5rem, 12vw, 9rem)' }}
            >
              CHICAGO
            </span>
            <span
              className="block text-red-600"
              style={{
                fontSize: 'clamp(3.5rem, 12vw, 9rem)',
                textShadow: '0 0 120px rgba(220,38,38,0.35)',
              }}
            >
              CRIME
            </span>
          </h1>

          {/* Description */}
          <p className="text-gray-500 text-sm max-w-xl mx-auto leading-relaxed">
            Query the Chicago crime database - updated every day with a 10-day lag
            {lastUpdated && (
              <> (last updated <span className="text-gray-300 font-medium">{lastUpdated}</span>)</>
            )}
            {' '}- in natural language and get the answers.
          </p>
        </header>

        {/* ── Chat container ── */}
        <div className="flex-1 w-full max-w-2xl mx-auto px-4 pb-8 flex flex-col min-h-0">
          <div
            className="flex flex-col flex-1 rounded-2xl overflow-hidden"
            style={{
              background: 'var(--card)',
              border: '1px solid var(--border)',
              minHeight: '360px',
            }}
          >
            <ChatInterface />
          </div>
        </div>
      </div>
    </main>
  )
}
