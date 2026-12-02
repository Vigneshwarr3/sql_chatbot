/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  experimental: {
    // Next 14: run src/instrumentation.ts on server start (Langfuse tracing setup)
    instrumentationHook: true,
    // Load these from node_modules at runtime instead of bundling them.
    // (Next 14 name; renamed `serverExternalPackages` in Next 15.)
    serverComponentsExternalPackages: [
      'pg',
      'groq-sdk',
      '@langfuse/otel',
      '@langfuse/tracing',
      '@langfuse/client',
      '@opentelemetry/sdk-trace-node',
    ],
  },
  async rewrites() {
    // When BACKEND_URL is set (Vercel/remote proxy mode), forward /api/chat there.
    // When unset (self-hosted Docker), the built-in API route handles it directly.
    const backendUrl = process.env.BACKEND_URL
    if (!backendUrl) return []
    return [
      {
        source: '/api/chat',
        destination: `${backendUrl}/api/chat`,
      },
    ]
  },
}

export default nextConfig
