import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Demo - Chicago Crime',
}

// ─────────────────────────────────────────────────────────────
// 👉 Paste your YouTube video link here once it's ready.
// Use the "embed" URL format, e.g.:
//   https://www.youtube.com/embed/VIDEO_ID
// (Open the video on YouTube → Share → Embed → copy the src URL.)
// Leave it as an empty string to show a "coming soon" placeholder.
// ─────────────────────────────────────────────────────────────
const YOUTUBE_EMBED_URL = ''

export default function DemoPage() {
  return (
    <main className="min-h-[calc(100vh-4rem)] px-6 py-14" style={{ background: 'var(--bg)' }}>
      <div className="max-w-3xl mx-auto">
        <h1 className="text-2xl font-bold text-white mb-2">Demo</h1>
        <p className="text-sm text-gray-500 mb-8 leading-relaxed">
          A walkthrough of how this project was built, from data ingestion to the AI agent to
          this chat interface.
        </p>

        <div
          className="rounded-xl overflow-hidden aspect-video flex items-center justify-center"
          style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
        >
          {YOUTUBE_EMBED_URL ? (
            <iframe
              className="w-full h-full"
              src={YOUTUBE_EMBED_URL}
              title="Project walkthrough"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          ) : (
            <p className="text-sm text-gray-600">Demo video coming soon.</p>
          )}
        </div>
      </div>
    </main>
  )
}
