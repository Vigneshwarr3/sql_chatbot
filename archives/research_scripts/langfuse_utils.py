"""
langfuse_utils.py
=================
Isolates every direct call into the Langfuse Python SDK (v4.x, OTel-based)
so that experiment_runner.py and compare_query_results.py don't need to
know Langfuse API details. If the SDK surface changes, this is the only
file that needs fixing.

Design note on trace/score linkage
-----------------------------------
experiment_runner.py and compare_query_results.py run as two separate
processes at two separate times (generate SQL now, score it later once
ground-truth/agent results have both been re-executed against Postgres).
Rather than persist a trace id somewhere new, each row's Langfuse trace id
is *deterministic*: seeded from f"{stage}:{row_id}" via
`Langfuse.create_trace_id(seed=...)`. experiment_runner.py creates the trace
with that id when it invokes the agent; push_scores() regenerates the exact
same id later to attach ex_hard/ex_soft scores to it. Idempotent by
construction — no bookkeeping required.
"""

from typing import Optional

from langfuse import Langfuse, get_client
from langfuse.langchain import CallbackHandler


def get_langfuse_client() -> Langfuse:
    """Reads LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY / LANGFUSE_HOST from env."""
    return get_client()


def trace_id_for(stage: str, row_id: int) -> str:
    client = get_langfuse_client()
    return client.create_trace_id(seed=f"{stage}:{row_id}")


def invoke_config(stage: str, row_id: int) -> dict:
    """LangChain `config` dict that attaches Langfuse tracing (with a
    deterministic, stage+row-scoped trace id) plus stage metadata/tags to a
    single agent invocation."""
    client = get_langfuse_client()
    trace_id = trace_id_for(stage, row_id)
    handler = CallbackHandler(trace_context={"trace_id": trace_id})
    return {
        "callbacks": [handler],
        "metadata": {"stage": stage, "row_id": str(row_id), "langfuse_session_id": stage},
        "tags": [stage],
    }


def ensure_dataset(dataset_name: str, rows: list[dict]) -> None:
    """Idempotently upload eval rows as a Langfuse Dataset. Each row must
    have keys: id, question, sql_query, complexity."""
    client = get_langfuse_client()
    try:
        existing = client.get_dataset(dataset_name)
        existing_row_ids = {
            item.metadata.get("row_id") for item in existing.items if item.metadata
        }
    except Exception:
        client.create_dataset(name=dataset_name)
        existing_row_ids = set()

    for row in rows:
        row_id = str(row["id"])
        if row_id in existing_row_ids:
            continue
        client.create_dataset_item(
            dataset_name=dataset_name,
            input={"question": row["question"]},
            expected_output={"sql": row["sql_query"]},
            metadata={"row_id": row_id, "complexity": row["complexity"]},
        )
    client.flush()


def push_scores(stage: str, row_id: int, ex_hard: Optional[int], ex_soft: Optional[int]) -> None:
    """Attach ex_hard/ex_soft as Langfuse scores on the trace already created
    (with a matching deterministic id) by invoke_config() for this stage/row."""
    client = get_langfuse_client()
    trace_id = trace_id_for(stage, row_id)
    if ex_hard is not None:
        client.create_score(trace_id=trace_id, name="ex_hard", value=float(ex_hard), data_type="NUMERIC")
    if ex_soft is not None:
        client.create_score(trace_id=trace_id, name="ex_soft", value=float(ex_soft), data_type="NUMERIC")
    client.flush()
