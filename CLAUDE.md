# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A text-to-SQL agent that answers natural-language questions about Chicago crime data (2020–present, ~7M rows in PostgreSQL). A LangGraph pipeline turns a question into a validated SELECT query, runs it, and summarizes the results in plain English. Live demo: text2sql.vigneshwarr.com.

The repo contains **two independent implementations of the same agent pipeline** that must be kept in mind separately — see Architecture below.

## Repository layout

- **Root (`*.py`, `*.ipynb`)** — the Python/LangGraph agent, the prompt-engineering experiment harness, and evaluation tooling. This is the primary research/experimentation surface.
- **`web/`** — the deployed Next.js production app (chat UI + its own TypeScript reimplementation of the agent, in `web/src/app/api/chat/route.ts`). Also contains `web/api-server/` (an alternative standalone Express server with the same logic, for non-Next.js deployment).
- **`langfuse/`** — a full vendored clone of the Langfuse monorepo (self-hosted LLM observability platform), used only as local tracing infra. It is untracked in this repo's git (own git history) and unrelated to the agent's application code — don't edit it when working on the SQL agent itself.
- **`Reference/`** — gitignored legacy material from a separate Chicago-crime data-engineering project (Airflow DAGs, Great Expectations, Vault config, an older full-stack `chicago-crime-app/`). Not part of this app; only relevant if asked about the upstream data pipeline that populates the database.
- **`images/`** — architecture diagrams referenced by README.md.

## Architecture

### Two parallel agent implementations — different DBs, must stay in sync manually

1. **Python/LangGraph** (`sql_agent_pipeline.py`), used by the evaluation/experiment scripts. Targets the `chicago_crime` database — a single flat table.
2. **TypeScript** (`web/src/app/api/chat/route.ts`), used by the production web app. Targets `chicago_crime_new` — a normalized schema (`crime_incidents` fact table + `district_names`/`community_area_names`/`ward_names` lookup tables), so its system prompt additionally has to teach the LLM to JOIN on names instead of hardcoding numeric IDs.

Both reimplement the same node sequence (relevance check → schema fetch → generate query → validate → run → synthesize answer) and the same relevance-check heuristics (action-verb + data-context word lists), but the schemas, system prompts, and language runtimes are independent. **A fix to one (e.g. relevance heuristics, retry logic, quoting rules) does not automatically apply to the other — check both when changing shared agent behavior.**

There is also a third, older, more general agent in `sql_agent.py`: a tool-calling LangGraph agent (`list_tables → call_get_schema → get_schema → generate_query → check_query → run_query → generate_answer`) built for models with unreliable tool-calling (e.g. local Ollama models), with multi-pass fallback parsing of tool calls from plain text. It's a more generic/reusable builder (`build_agent(model, db, tools)`, `build_groq_agent(...)`) rather than the fixed pipeline used by the eval harness.

The three `.ipynb` notebooks (`sql_agent.py`/`_v2`/`_v3`) are the exploratory history that `sql_agent_pipeline.py` (v3's graph, prompt extracted as a parameter) and `run_evaluation.py` (v2's graph, inlined) were later extracted from. `sql_agent_pipeline.py`'s docstring explains it deliberately copies v3 verbatim except for parameterizing the prompt, so that swapping prompts is the only variable in the stage experiments.

### Prompt-engineering experiment framework

This is a controlled experiment across 4 system-prompt variants for the query-generation node, evaluated on the same fixed dataset:

- **`prompt_stages.py`** — the 4 stage prompts (`stage1_simple` → `stage2_rules` → `stage3_one_shot` → `stage4_few_shot`), each stage layering more guidance onto the last. Only this prompt varies between stages; every other pipeline node is identical (enforced by `sql_agent_pipeline.py`).
- **`eval_config.py`** — single source of truth for dataset splits: `evaluation_dataset_v1.csv` has 100 rows, contiguous by complexity (Easy=1-30, Medium=31-70, Hard=71-100). `RESERVED_FEWSHOT_IDS` are excluded from scoring (they're baked into the stage3/4 prompts as examples). `DEV_SUBSET_IDS` is a fixed 20-question stratified subset for cheap iteration.
- **`experiment_runner.py`** — runs one stage over the dataset through `sql_agent_pipeline.py`, writes `evaluation_results_{stage}.csv`. Retries Groq 429s with backoff (rate limits are infra noise, not signal about prompt quality). Optionally traces every invocation to Langfuse.
- **`compare_query_results.py`** — re-executes both ground-truth and agent SQL against Postgres and scores them: `ex_hard` (strict JSON match) and `ex_soft` (relational set-equivalence, ignoring column names/order/precision, falling back to an LLM judge — `llama-3.1-8b-instant` via Groq — only when set-equivalence fails).
- **`langfuse_utils.py`** — all direct Langfuse SDK (v4, OTel-based) calls live here. Trace IDs are deterministic (`seed=f"{stage}:{row_id}"`) so `experiment_runner.py` (creates the trace) and `compare_query_results.py` (attaches scores later, in a separate process) can independently regenerate the same trace ID without persisting any linkage state.
- **`run_evaluation.py`** — the older, single-pipeline-version evaluator (predates the multi-stage experiment framework; uses its own inlined copy of the agent rather than `sql_agent_pipeline.py`).

## Commands

### Python agent / evaluation (root)

No formal test suite — correctness is measured via the evaluation pipeline below, not unit tests.

```bash
# Install deps (pinned; re-verify with pip freeze if bumping)
pip install -r requirements.txt

# Run one prompt-engineering stage over the dev subset (fast iteration)
python experiment_runner.py --stage stage2_rules --dev-subset

# Full run for a stage, excluding the ids reserved as prompt examples
python experiment_runner.py --stage stage4_few_shot --start 1 --end 100

# Resume an interrupted run / re-run specific ids
python experiment_runner.py --stage stage2_rules --resume
python experiment_runner.py --stage stage2_rules --ids 5 42

# Score a stage's results (EX hard/soft) and optionally push scores to Langfuse
python compare_query_results.py --input evaluation_results_stage2_rules.csv --stage stage2_rules

# Legacy single-pipeline evaluator
python run_evaluation.py --start 1 --end 30   # e.g. Easy only
python run_evaluation.py --resume
```

Some scripts have a conda-env shebang (`#!/opt/miniconda3/envs/nlp/bin/python`) reflecting the original dev setup — invoke with whatever Python has `requirements.txt` installed if that env doesn't exist locally.

### Web app (`web/`)

```bash
cd web
cp .env.example .env.local   # set GROQ_API_KEY, DATABASE_URL (+ DATABASE_SSL if needed)
npm install
npm run dev                  # http://localhost:3000
npm run build
npm run lint
```

### Standalone API server (`web/api-server/`, alternative to the Next.js API route)

Reads env from `web/.env.local` (one level up). Same GROQ/DATABASE_URL vars as above, plus `PORT` (default 3001).

## Environment variables

- Root `.env`: `GROQ_API_KEY`, and optionally `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY`/`LANGFUSE_HOST` (only needed for experiment tracing — silently no-ops if absent).
- `web/.env.local`: `GROQ_API_KEY`, `DATABASE_URL`, `DATABASE_SSL` (`"true"` to enable), optional `GROQ_MODEL` override (defaults to `llama-3.3-70b-versatile` in the web app vs. `openai/gpt-oss-120b` in the Python eval scripts — another point where the two implementations diverge).

## Deployment

`.github/workflows/deploy.yml` deploys on push to `main`: SSHes (via Tailscale) into the production server, `git pull`s, and runs `docker compose up -d --build` in `web/`. `web/docker-compose.yml` joins an external `data-infra-network` to reach the production Postgres (`postgres_db`) and points `DATABASE_URL` at `chicago_crime_new` — the same DB the web app's TypeScript agent is written for.
