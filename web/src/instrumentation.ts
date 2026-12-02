// Next.js runs register() once when the server starts.
// It sends Langfuse tracing spans to the self-hosted Langfuse instance.
//
// Tracing is opt-in: without LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY nothing
// is registered, and the app behaves exactly as it does without Langfuse.
//
// Reads LANGFUSE_BASE_URL, LANGFUSE_TRACING_ENVIRONMENT and LANGFUSE_RELEASE
// from the environment.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  let flush: (() => Promise<void>) | undefined

  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) {
    console.info('[langfuse] LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY not set: tracing disabled')
  } else {
    const { LangfuseSpanProcessor } = await import('@langfuse/otel')
    const { NodeTracerProvider } = await import('@opentelemetry/sdk-trace-node')

    // By default this processor exports only Langfuse spans and GenAI spans.
    // Next.js's own HTTP and render spans are not sent.
    const provider = new NodeTracerProvider({
      spanProcessors: [new LangfuseSpanProcessor()],
    })
    provider.register()
    flush = () => provider.shutdown()

    console.info(
      `[langfuse] tracing enabled -> ${process.env.LANGFUSE_BASE_URL ?? '(default URL)'} ` +
        `env=${process.env.LANGFUSE_TRACING_ENVIRONMENT ?? 'default'} release=${process.env.LANGFUSE_RELEASE ?? 'unset'}`,
    )
  }

  // Spans are sent in batches, up to 5 s apart. When the container stops
  // (deploys, restarts) we must send the last batch before exiting, or the
  // final requests' traces are lost.
  //
  // With NEXT_MANUAL_SIG_HANDLE set (see Dockerfile), Next.js leaves SIGTERM and
  // SIGINT to us. Flush the spans, waiting at most 5 s (inside Docker's 10 s
  // stop timeout), then exit.
  if (process.env.NEXT_MANUAL_SIG_HANDLE) {
    const onSignal = async (signal: NodeJS.Signals) => {
      console.info(`[shutdown] ${signal} received${flush ? ': flushing Langfuse spans' : ''}`)
      if (flush) {
        await Promise.race([
          flush().catch(e => console.error('[shutdown] Langfuse flush failed:', e)),
          new Promise(resolve => setTimeout(resolve, 5000)),
        ])
      }
      process.exit(0)
    }
    process.once('SIGTERM', onSignal)
    process.once('SIGINT', onSignal)
  }
}
