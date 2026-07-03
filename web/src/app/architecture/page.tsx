import type { Metadata } from 'next'
import { getDatasetStats } from '@/lib/stats'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Architecture - Chicago Crime',
}

function formatRowCount(totalRows: number | null): string {
  if (totalRows === null) return '~7M rows'
  return totalRows >= 1_000_000
    ? `${(totalRows / 1_000_000).toFixed(1)}M+ rows`
    : `${totalRows.toLocaleString()} rows`
}

function FlowBlock({
  title,
  subtitle,
  description,
  accent = false,
}: {
  title: string
  subtitle?: string
  description: string
  accent?: boolean
}) {
  return (
    <div
      className="rounded-xl px-5 py-4 text-left"
      style={{
        background: accent ? 'rgba(220,38,38,0.06)' : 'var(--card)',
        border: `1px solid ${accent ? 'rgba(220,38,38,0.3)' : 'var(--border)'}`,
      }}
    >
      <p className={`font-semibold text-sm ${accent ? 'text-red-400' : 'text-gray-100'}`}>
        {title}
      </p>
      {subtitle && <p className="text-[11px] text-gray-600 mt-0.5">{subtitle}</p>}
      <p className="text-xs text-gray-500 mt-2 leading-relaxed">{description}</p>
    </div>
  )
}

function Arrow({ vertical = false, responsive = false }: { vertical?: boolean; responsive?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center text-gray-700 ${
        vertical ? 'py-1' : 'px-2'
      } ${responsive ? 'py-1 md:py-0 md:px-2' : ''}`}
    >
      <svg
        className={`w-4 h-4 md:w-5 md:h-5 ${
          vertical ? 'rotate-90' : responsive ? 'rotate-90 md:rotate-0' : ''
        }`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <line x1="5" y1="12" x2="19" y2="12" />
        <polyline points="12 5 19 12 12 19" />
      </svg>
    </div>
  )
}

const PIPELINE_STEPS = [
  {
    name: 'Relevance Check',
    description: 'Filters out off-topic questions (math, trivia, etc.) before wasting API calls.',
  },
  {
    name: 'Schema Fetch',
    description: 'Reads the live database structure so the LLM knows exactly what columns exist.',
  },
  {
    name: 'Generate Query',
    description: 'The LLM writes a SQL query tailored to the question.',
  },
  {
    name: 'Validate Query',
    description: 'Checks for syntax errors and blocks any data-modifying statements - retries up to 3x.',
  },
  {
    name: 'Run Query',
    description: 'Executes the validated SQL against PostgreSQL.',
  },
  {
    name: 'Synthesize Answer',
    description: 'The LLM reads the results and writes a plain-English summary.',
  },
]

function techStack(totalRows: number | null) {
  return [
    { label: 'LLM', value: 'Groq - LLaMA 3.3 70B' },
    { label: 'Agent Framework', value: 'LangGraph' },
    { label: 'Database', value: `PostgreSQL (${formatRowCount(totalRows)})` },
    { label: 'Data Pipeline', value: 'Apache Airflow (weekly ingestion)' },
    { label: 'Deployment', value: 'Docker, Cloudflare Tunnel' },
  ]
}

export default async function ArchitecturePage() {
  const stats = await getDatasetStats().catch(() => null)
  const totalRows = stats?.totalRows ?? null

  return (
    <main className="min-h-[calc(100vh-4rem)] px-6 py-14" style={{ background: 'var(--bg)' }}>
      <div className="max-w-3xl mx-auto">
        <h1 className="text-2xl font-bold text-white mb-2">Architecture</h1>
        <p className="text-sm text-gray-500 mb-12 leading-relaxed">
          How a question typed into the chat becomes a SQL query, runs against Chicago&apos;s
          crime database, and comes back as a plain-English answer.
        </p>

        {/* ── Overall data flow ── */}
        <section className="mb-14">
          <h2 className="text-xs font-semibold tracking-[0.14em] text-gray-600 uppercase mb-4">
            Overall Flow
          </h2>

          <div className="flex flex-col items-stretch gap-0 mb-1">
            <FlowBlock
              title="Weekly Data Ingestion"
              subtitle="Airflow"
              description="A scheduled Airflow pipeline pulls the latest Chicago crime records from the city's open data portal every week."
            />
            <Arrow vertical />
            <FlowBlock
              title="PostgreSQL Database"
              subtitle="Docker container"
              description={`${formatRowCount(totalRows)} of crime records (2020-present), kept fresh by ingestion and queried directly by the agent.`}
            />
            <Arrow vertical />
          </div>

          <div className="flex flex-col md:flex-row md:items-stretch gap-0">
            <div className="flex-1">
              <FlowBlock title="User Question" description="A natural-language question typed into the chat." />
            </div>
            <Arrow responsive />
            <div className="flex-[1.4]">
              <FlowBlock
                title="LangGraph AI Agent"
                accent
                description="Orchestrates the six-step pipeline below to turn the question into SQL and the results into an answer."
              />
            </div>
            <Arrow responsive />
            <div className="flex-1">
              <FlowBlock title="Natural Language Answer" description="A plain-English response, with the SQL and raw results available alongside it." />
            </div>
          </div>
        </section>

        {/* ── Agent pipeline ── */}
        <section className="mb-14">
          <h2 className="text-xs font-semibold tracking-[0.14em] text-gray-600 uppercase mb-2">
            Agent Pipeline
          </h2>
          <p className="text-xs text-gray-600 mb-5 leading-relaxed">
            The agent doesn&apos;t just ask the LLM for SQL and run it - every question passes
            through a structured pipeline to keep answers accurate and safe.
          </p>

          <div className="flex flex-col">
            {PIPELINE_STEPS.map((step, i) => (
              <div key={step.name} className="flex gap-4">
                <div className="flex flex-col items-center">
                  <div
                    className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold text-red-400 flex-shrink-0"
                    style={{ background: 'rgba(220,38,38,0.1)', border: '1px solid rgba(220,38,38,0.3)' }}
                  >
                    {i + 1}
                  </div>
                  {i < PIPELINE_STEPS.length - 1 && (
                    <div className="w-px flex-1 my-1" style={{ background: 'var(--border)' }} />
                  )}
                </div>
                <div className="pb-6">
                  <p className="text-sm font-medium text-gray-100">{step.name}</p>
                  <p className="text-xs text-gray-500 mt-1 leading-relaxed">{step.description}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ── Tech stack ── */}
        <section>
          <h2 className="text-xs font-semibold tracking-[0.14em] text-gray-600 uppercase mb-4">
            Tech Stack
          </h2>
          <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
            {techStack(totalRows).map((row, i) => (
              <div
                key={row.label}
                className="flex items-center justify-between px-5 py-3 text-sm"
                style={{
                  background: i % 2 === 0 ? 'var(--card)' : 'transparent',
                  borderTop: i === 0 ? 'none' : '1px solid var(--border)',
                }}
              >
                <span className="text-gray-500">{row.label}</span>
                <span className="text-gray-200 font-medium">{row.value}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
