#!/usr/bin/env python
"""
experiment_runner.py
=====================
Runs one prompt-engineering stage (see prompt_stages.py) over
evaluation_dataset_v1.csv through the shared LangGraph pipeline
(sql_agent_pipeline.py) and writes evaluation_results_{stage}.csv, in the
same column format run_evaluation.py already writes. Every agent
invocation is traced to Langfuse (tagged by stage) if Langfuse credentials
are configured; if not, tracing is silently a no-op.

Usage
-----
    # Fast dev-subset run (20 fixed questions, see eval_config.py)
    python experiment_runner.py --stage stage2_rules --ids $(python -c \
        "from eval_config import DEV_SUBSET_IDS; print(*DEV_SUBSET_IDS)")

    # Full run, excluding the 4 ids reserved as prompt examples
    python experiment_runner.py --stage stage2_rules --start 1 --end 100 \
        --exclude-ids 4 14 22 63

    # Resume / re-run specific ids work the same way as run_evaluation.py
    python experiment_runner.py --stage stage4_few_shot --resume
"""

import argparse
import csv
import io
import os
import time
from pathlib import Path
from urllib.parse import quote_plus

from dotenv import load_dotenv
from langchain_groq import ChatGroq
from langchain_community.utilities import SQLDatabase

from eval_config import DEV_SUBSET_IDS, RESERVED_FEWSHOT_IDS, STAGES
from prompt_stages import STAGE_PROMPTS
from sql_agent_pipeline import build_sql_agent, invoke_agent

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
INPUT_CSV = BASE_DIR / "evaluation_dataset_v1.csv"

GROQ_API_KEY = os.getenv("GROQ_API_KEY")
DB_USER = os.getenv("DB_USER", "admin")
DB_PASSWORD = os.getenv("DB_PASSWORD")
DB_HOST = os.getenv("DB_HOST")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "chicago_crime")
DB_URI = f"postgresql://{DB_USER}:{quote_plus(DB_PASSWORD or '')}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
MODEL_NAME = "openai/gpt-oss-120b"

REQUEST_DELAY = 3.0

OUTPUT_FIELDS = [
    "id", "complexity", "question",
    "ground_truth_sql", "agent_sql_query", "agent_answer", "error_log",
]


def _output_csv_for(stage: str) -> Path:
    return BASE_DIR / f"evaluation_results_{stage}.csv"


def load_completed_ids(path: Path) -> set[int]:
    if not path.exists():
        return set()
    with open(path, newline="", encoding="utf-8") as f:
        return {int(row["id"]) for row in csv.DictReader(f) if row.get("id", "").isdigit()}


def read_evaluation_dataset(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _invoke_with_retry(app, question: str, config: dict | None, max_attempts: int = 4) -> dict:
    """Retry on Groq 429s (token-per-minute rate limits) with backoff — these
    are infra noise, not a signal about prompt quality, and would otherwise
    unfairly penalize whichever stage happens to hit the limit."""
    for attempt in range(1, max_attempts + 1):
        try:
            return invoke_agent(app, question, config=config)
        except Exception as exc:
            is_rate_limit = "429" in str(exc) or "rate_limit" in str(exc).lower()
            if not is_rate_limit or attempt == max_attempts:
                raise
            wait = 8 * attempt
            print(f"         [rate limited, retrying in {wait}s — attempt {attempt}/{max_attempts}]")
            time.sleep(wait)


def _langfuse_configured() -> bool:
    return bool(os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"))


def _try_langfuse_config(stage: str, row_id: int) -> dict | None:
    """Best-effort Langfuse tracing config; returns None (no tracing) if
    Langfuse isn't configured/importable rather than failing the run."""
    if not _langfuse_configured():
        return None
    try:
        import langfuse_utils
        return langfuse_utils.invoke_config(stage, row_id)
    except Exception as exc:
        print(f"      [Langfuse tracing skipped: {exc}]")
        return None


def main():
    parser = argparse.ArgumentParser(description="Run one prompt-engineering stage over evaluation_dataset_v1.csv")
    parser.add_argument("--stage", required=True, choices=STAGES, help="Which prompt stage to run")
    parser.add_argument("--start", type=int, default=1, help="First question id to run (inclusive)")
    parser.add_argument("--end", type=int, default=100, help="Last question id to run (inclusive)")
    parser.add_argument("--resume", action="store_true", help="Skip rows already in the output file")
    parser.add_argument("--ids", type=int, nargs="+", help="Re-run only these specific question ids (overrides --start/--end)")
    parser.add_argument("--exclude-ids", type=int, nargs="+", default=RESERVED_FEWSHOT_IDS,
                        help="Ids to skip (default: the ids reserved as prompt examples)")
    parser.add_argument("--dev-subset", action="store_true",
                        help="Shortcut for --ids <the fixed 20-question dev subset>")
    parser.add_argument("--no-langfuse", action="store_true", help="Disable Langfuse tracing for this run")
    args = parser.parse_args()

    stage = args.stage
    output_csv = _output_csv_for(stage)

    print(f"Connecting to database ({DB_NAME}) …")
    db = SQLDatabase.from_uri(DB_URI)
    llm = ChatGroq(model=MODEL_NAME, temperature=0, api_key=GROQ_API_KEY)
    app = build_sql_agent(STAGE_PROMPTS[stage], llm, db)
    print(f"Agent ready for stage='{stage}'. DB dialect: {db.dialect}")
    if args.no_langfuse or not _langfuse_configured():
        print("Langfuse tracing: OFF (no credentials in .env or --no-langfuse passed)\n")
    else:
        print("Langfuse tracing: ON\n")

    all_rows = read_evaluation_dataset(INPUT_CSV)

    if args.dev_subset:
        id_set = set(DEV_SUBSET_IDS)
        rows = [r for r in all_rows if int(r["id"]) in id_set]
    elif args.ids:
        id_set = set(args.ids)
        rows = [r for r in all_rows if int(r["id"]) in id_set]
    else:
        rows = [r for r in all_rows if args.start <= int(r["id"]) <= args.end]

    exclude_set = set(args.exclude_ids or [])
    rows = [r for r in rows if int(r["id"]) not in exclude_set]

    completed_ids = load_completed_ids(output_csv) if args.resume else set()

    existing_results: dict[int, dict] = {}
    use_patch_mode = bool(args.ids or args.dev_subset)
    if use_patch_mode and output_csv.exists():
        with open(output_csv, newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                if row.get("id", "").isdigit():
                    existing_results[int(row["id"])] = row

    if use_patch_mode:
        out_f = io.StringIO()
    else:
        out_f = open(output_csv, "a" if args.resume else "w", newline="", encoding="utf-8")
    writer = csv.DictWriter(out_f, fieldnames=OUTPUT_FIELDS, quoting=csv.QUOTE_ALL)
    if use_patch_mode or not output_csv.exists() or not args.resume:
        writer.writeheader()

    total = len(rows)
    success = 0
    failed = 0

    try:
        for i, row in enumerate(rows, start=1):
            qid = int(row["id"])
            complexity = row["complexity"]
            question = row["question"]
            gt_sql = row["sql_query"]

            if args.resume and qid in completed_ids:
                print(f"[{i}/{total}] id={qid} — already done, skipping.")
                continue

            print(f"[{i}/{total}] id={qid} ({complexity}) — {question[:70]}…")

            config = None if args.no_langfuse else _try_langfuse_config(stage, qid)

            try:
                result = _invoke_with_retry(app, question, config)

                agent_sql = result.get("sql_query") or ""
                agent_answer = result.get("answer") or ""
                error_log = " | ".join(result.get("error_log") or [])

                writer.writerow({
                    "id": qid,
                    "complexity": complexity,
                    "question": question,
                    "ground_truth_sql": gt_sql,
                    "agent_sql_query": agent_sql,
                    "agent_answer": agent_answer,
                    "error_log": error_log,
                })
                out_f.flush()

                status = "OK" if agent_sql else "NO_SQL"
                print(f"         → {status} | answer preview: {agent_answer[:80]!r}")
                success += 1

            except Exception as exc:
                failed += 1
                print(f"         → ERROR: {exc}")
                writer.writerow({
                    "id": qid,
                    "complexity": complexity,
                    "question": question,
                    "ground_truth_sql": gt_sql,
                    "agent_sql_query": "",
                    "agent_answer": "",
                    "error_log": f"Script exception: {exc}",
                })
                out_f.flush()

            if i < total:
                time.sleep(REQUEST_DELAY)

    finally:
        if not use_patch_mode:
            out_f.close()

    if use_patch_mode:
        out_f.seek(0)
        for new_row in csv.DictReader(out_f):
            if new_row.get("id", "").isdigit():
                existing_results[int(new_row["id"])] = new_row

        id_order = [int(r["id"]) for r in all_rows]
        full_rows = [existing_results[qid] for qid in id_order if qid in existing_results]

        with open(output_csv, "w", newline="", encoding="utf-8") as f:
            fieldnames = list(full_rows[0].keys()) if full_rows else OUTPUT_FIELDS
            w = csv.DictWriter(f, fieldnames=fieldnames, quoting=csv.QUOTE_ALL, extrasaction="ignore")
            w.writeheader()
            w.writerows(full_rows)

    print(f"\n{'='*60}")
    print(f"Stage={stage}  Total={total}  Success={success}  Failed={failed}")
    print(f"Results saved to: {output_csv}")


if __name__ == "__main__":
    main()
