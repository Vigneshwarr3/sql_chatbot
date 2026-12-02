# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

The production text-to-SQL chat app for Chicago crime data (2020–present, ~7M rows in PostgreSQL). A user asks a question in plain English. The agent turns it into a validated SELECT query, runs it, and summarizes the results. Live: text2sql.vigneshwarr.com.

The research side of the project (the prompt-engineering experiments, the 100-question benchmark, scoring and the LLM judge) lives in a **separate repo**, `chicago-text2sql-benchmark` (github.com/Vigneshwarr3/chicago-text2sql). A local clone of it sits in this folder but is gitignored here. Make research and benchmark changes there, not in this repo.

## Repository layout

- **`web/`**: the deployed Next.js 14 app. It holds the chat UI plus a TypeScript implementation of the agent in `web/src/app/api/chat/route.ts`. This is the live code.
- **`archives/`**: old material, kept for reference only and not used by anything:
  - the exploratory notebooks (`sql_agent*.ipynb`) and the older tool-calling agent (`sql_agent.py`)
  - the legacy evaluator (`run_evaluation.py`)
  - `research_scripts/`: the pre-benchmark-repo working copies of the Python LangGraph pipeline and experiment harness, including the first Langfuse eval integration in `langfuse_utils.py`
  - `results_raw/` and `old_results/`: old experiment outputs
  - `paper/`: the finished report, LaTeX sources, figures and notes
- **`chicago-text2sql-benchmark/`**: gitignored local clone of the research repo (see above). It has its own git history.
- **`Reference/`**: gitignored material from the upstream Chicago-crime data-engineering project. It includes the Airflow DAGs that populate the database, a Neo4j load DAG relevant to the planned RAG chatbot, and an older full-stack app. It is not part of this app.
- **`images/`**: architecture diagrams referenced by README.md.

## Architecture

`route.ts` runs a fixed pipeline per request: relevance check (LLM classifier) → schema fetch (`information_schema`) → generate SQL (Groq LLM) → validate (`EXPLAIN` plus a DML block) with up to 3 generate/validate attempts, feeding the last error back to the model → run query → synthesize answer (LLM). Questions judged off-topic get an LLM refusal instead, and its prompt forbids stating any facts or numbers.

**Relevance check.** `RELEVANCE_PROMPT` describes what the database contains and asks for `{"relevant": bool, "reason": ...}`.

- It judges the intended meaning, so misspellings and informal wording are fine. It treats the user's text only as a question to classify.
- If unsure, it says relevant. It also **fails open**: a classifier error or output it can't parse counts as relevant, because the SQL step can still return `INVALID_REQUEST`.
- It replaced a keyword rule (action phrase + data word). That rule rejected valid questions with no listed word or with a typo, and it accepted off-topic ones that mentioned "Chicago".

**Conversation memory (follow-up questions).**

- **Where history lives.** The browser holds the conversation, and a page reload starts a fresh one. With each question it sends the last 5 completed turns as `history`: question, interpreted question, SQL, answer, row count, first rows. The server stays stateless.
- **Validation.** `web/src/lib/history.ts` treats that history as untrusted input: it caps the number of turns and the field lengths. Any SQL generated from it still goes through normal validation.
- **Rewriting.** When there is history, a `contextualize-question` LLM step runs first. It rewrites the follow-up into a standalone question, e.g. "what about 2022?" → "How many thefts … in 2022?". Every later step, including the relevance check, uses the rewritten question.
- **Previous SQL.** `generate-sql` also gets the earlier turns' SQL, so "by month" or "only arrests" modifies the previous query.
- **Response.** The response includes `standalone_question` when the question was rewritten. The UI doesn't display it, but sends it back in later turns' history.
- **Why not Langfuse or a database.** Langfuse is deliberately not the memory store: ingestion is asynchronous, which would race with fast follow-ups, and tracing must stay optional. Because sessions end on reload, no database is needed.

The app targets the `chicago_crime_new` database, which has a normalized schema: a `crime_incidents` fact table plus the `district_names`, `community_area_names` and `ward_names` lookup tables. The system prompt therefore teaches the model to JOIN on names rather than hardcode numeric IDs.

The Python LangGraph pipeline in the benchmark repo implements the same node sequence, but against a different database (`chicago_crime`, a single flat table) with different prompts. It still uses the **old keyword relevance rule**, kept on purpose so the published benchmark results reproduce; in the benchmark it rejects 8 in-scope questions. **The two do not share code. A behavior fix in one (heuristics, retry logic, quoting rules) has to be ported to the other by hand.**

## Observability (Langfuse)

A self-hosted Langfuse v4 instance serves all projects. It runs on the production server from `~/infra/langfuse`, a compose project that lives only on the server and is not in this repo.

| From | Langfuse URL |
|---|---|
| Containers on the server (join the external `observability-network`) | `http://langfuse-web:3000` |
| Anywhere else (UI behind Cloudflare Access; `/api/public/*` bypasses Access for SDKs) | `https://langfuse.vigneshwarr.com` |

Each app uses its own Langfuse project and keys. This app's project is `sql-agent`. Separate production, eval and dev traffic with the `environment` attribute.

How this app uses Langfuse (SDK `@langfuse/*` v6, which needs Node 22+):

- **Setup.** `web/src/instrumentation.ts` registers the `LangfuseSpanProcessor`. This needs `experimental.instrumentationHook` in `next.config.mjs` on Next 14.
- **Opt-in.** Tracing only runs when `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set. Without them the app behaves exactly as before: no `trace_id` and no feedback UI. Keep it that way, so tracing can never break chat.
- **Trace shape.** `route.ts` makes one `chat` trace per request. It starts from `ROOT_CONTEXT` so the trace isn't parented to Next.js's own span, and it adds a child observation for each step:
  - `contextualize-question` (generation, follow-ups only)
  - `relevance-check` (generation)
  - `fetch-schema` (retriever)
  - `generate-sql` (generation, one per attempt)
  - `validate-sql` (guardrail, `WARNING` when invalid)
  - `run-query` (tool)
  - `synthesize-answer` / `off-topic-reply` (generations)
- **Outcome.** The root's `metadata.outcome` is one of `answered | off_topic | no_valid_sql | query_error | db_unavailable | error`.
- **Feedback.** The client sends a per-visit `sessionId` and an anonymous per-browser `userId` (localStorage), and gets `trace_id` back. `POST /api/feedback` writes a BOOLEAN score named `user_feedback` with id `<traceId>-user_feedback`, so a follow-up comment updates the same score rather than adding a second one.
- **Server config.** `docker-compose.yml` sets the internal `LANGFUSE_BASE_URL` and `LANGFUSE_TRACING_ENVIRONMENT=production`. The deploy workflow writes `LANGFUSE_RELEASE=<git sha>` to `web/.env.release`.
- **Reading data back.** Langfuse v4 runs in events-only mode, so the legacy `GET /api/public/traces` endpoint is unavailable. Use the UI or the v2 APIs.

## Commands

No test suite. Quality is measured by the benchmark repo's evaluation pipeline.

```bash
cd web
cp .env.example .env.local   # set GROQ_API_KEY, DATABASE_URL (+ DATABASE_SSL if needed)
npm install
npm run dev                  # http://localhost:3000
npm run build
npm run lint
```

## Environment variables (`web/.env.local` locally, `web/.env` on the server)

- `GROQ_API_KEY`, `DATABASE_URL`, `DATABASE_SSL` (`"true"` to enable)
- `GROQ_MODEL`: optional. The default in `route.ts` is `openai/gpt-oss-120b`.
- `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`: optional; they enable tracing and feedback. For local dev, also set `LANGFUSE_BASE_URL=https://langfuse.vigneshwarr.com` and `LANGFUSE_TRACING_ENVIRONMENT=development`.

## Deployment

`.github/workflows/deploy.yml` deploys on every push to `main`. It SSHes into the production server over Tailscale, runs `git pull`, and runs `docker compose up -d --build` in `web/`. Work on a branch and open a PR. A merge to `main` is a production deploy.

`web/docker-compose.yml` joins the external `data-infra-network` to reach Postgres (`postgres_db`). On the server, `postgres-docker.yaml` and `minio-docker.yaml` share the compose project name `docker`, so never run `--remove-orphans` against either file.
