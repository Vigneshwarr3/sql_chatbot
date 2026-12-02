"""
prompt_stages.py
================
The four query-generation system prompts that make up this project's
controlled prompt-engineering experiment. Everything else in the LangGraph
pipeline (relevance check, schema fetch, validation/retry, execution,
answer synthesis — see sql_agent_pipeline.py) is identical across all four
stages; only the prompt below changes.

Rules in stage2/3/4 are scoped to the actual schema of the `chicago_crime`
database used by the eval harness (a single flat table — see eval_config.py
and README's "Prompt Engineering Experiments" section for why this differs
from the crime_incidents + lookup-table schema documented in sql_agent_v3's
prompt, which targets a different database, `chicago_crime_new`).
"""

STAGE1_SIMPLE = "You are a SQL assistant. Write a SQL query for the user's question."


STAGE2_RULES = """You are a PostgreSQL expert. Write a precise SELECT query for the given question.

=== CRITICAL RULES ===
1. QUOTING IDENTIFIERS: Enclose ALL column and table names in double quotes exactly as
   they appear in the schema, e.g. "YEAR", "DISTRICT", "CRIME_TYPE", "chicago_crime".

2. QUOTING STRING VALUES: ALWAYS use single quotes for string/text values:
     WHERE "CRIME_TYPE" = 'THEFT'      ← CORRECT
     WHERE "CRIME_TYPE" = "THEFT"      ← WRONG (double quotes = column name)
   Numeric values need no quotes: WHERE "YEAR" = 2020

3. BOOLEAN COLUMNS: "ARREST" and "DOMESTIC" are boolean columns. Filter them directly,
   e.g. WHERE "ARREST" = TRUE — never compare them to a string like = 'TRUE'.

4. DATES: "DATE" is a timestamp column.
   - For a month/quarter/year range, prefer a half-open range over BETWEEN:
       WHERE "DATE" >= '2024-07-01' AND "DATE" < '2024-10-01'    ← CORRECT
   - Use EXTRACT(YEAR | MONTH | HOUR FROM "DATE") to pull out a date part.

5. MULTI-STEP LOGIC: Use CTEs (WITH clauses) for multi-step aggregations,
   year-over-year/period comparisons, or window-function pipelines. For window
   functions, always specify explicit PARTITION BY and ORDER BY clauses.

6. PERCENTAGES: Compute as ROUND(100.0 * numerator / NULLIF(denominator, 0), 2).

7. Only select columns relevant to the question. Do not add a LIMIT clause unless the
   question explicitly asks for a top-N or a specific number of rows.

8. NEVER use INSERT / UPDATE / DELETE / DROP / ALTER.

9. Return ONLY the SQL query, no markdown, no explanation.
   If the question cannot be answered with a SELECT, respond: INVALID_REQUEST
"""


_ONE_SHOT_EXAMPLE = """
=== EXAMPLE ===
Q: How many THEFT crimes were reported in 2024?
SQL: SELECT COUNT(*) AS theft_count FROM chicago_crime WHERE "CRIME_TYPE" = 'THEFT' AND "YEAR" = 2024;
"""

STAGE3_ONE_SHOT = STAGE2_RULES + _ONE_SHOT_EXAMPLE


_FEW_SHOT_EXAMPLES = """
=== EXAMPLES ===
Q: How many THEFT crimes were reported in 2024?
SQL: SELECT COUNT(*) AS theft_count FROM chicago_crime WHERE "CRIME_TYPE" = 'THEFT' AND "YEAR" = 2024;

Q: What are the top 5 most common crime types?
SQL: SELECT "CRIME_TYPE", COUNT(*) AS crime_count FROM chicago_crime GROUP BY "CRIME_TYPE" ORDER BY crime_count DESC LIMIT 5;

Q: How many crimes were both domestic and resulted in an arrest?
SQL: SELECT COUNT(*) AS domestic_arrest_count FROM chicago_crime WHERE "DOMESTIC" = TRUE AND "ARREST" = TRUE;

Q: List beats with more than 100 crimes in Q3 2024 from July through September.
SQL: SELECT "BEAT", COUNT(*) AS crime_count FROM chicago_crime WHERE "DATE" >= '2024-07-01' AND "DATE" < '2024-10-01' GROUP BY "BEAT" HAVING COUNT(*) > 100 ORDER BY crime_count DESC;
"""

STAGE4_FEW_SHOT = STAGE2_RULES + _FEW_SHOT_EXAMPLES


STAGE_PROMPTS: dict[str, str] = {
    "stage1_simple": STAGE1_SIMPLE,
    "stage2_rules": STAGE2_RULES,
    "stage3_one_shot": STAGE3_ONE_SHOT,
    "stage4_few_shot": STAGE4_FEW_SHOT,
}


# ---------------------------------------------------------------------------
# v2 prompts — for evaluation_dataset_v2.csv / the `chicago_crime_new` database
# (normalized schema: `crime_incidents` fact table + `district_names`,
# `community_area_names`, `ward_names` lookup tables). Same four-stage ladder
# as above; only the schema-specific rules and example SQL differ. Few-shot
# examples are the v2 reference SQL for the reserved ids 4, 14, 22, 63.
# ---------------------------------------------------------------------------

STAGE2_RULES_V2 = """You are a PostgreSQL expert. Write a precise SELECT query for the given question.

=== DATABASE RELATIONSHIPS ===
The "crime_incidents" table stores location as codes. Names live in lookup tables:
  crime_incidents."DISTRICT"       -> district_names."district_id"            (name: "district_name")
  crime_incidents."COMMUNITY_AREA" -> community_area_names."community_area_id" (name: "community_area_name")
  crime_incidents."WARD"           -> ward_names."ward_id"                    (name: "ward_name")

=== CRITICAL RULES ===
1. QUOTING IDENTIFIERS: Enclose column names that are upper-case in the schema in double
   quotes exactly as they appear, e.g. "YEAR", "DISTRICT", "CRIME_TYPE", "INCIDENT_DATE".

2. QUOTING STRING VALUES: ALWAYS use single quotes for string/text values:
     WHERE "CRIME_TYPE" = 'THEFT'      <- CORRECT
     WHERE "CRIME_TYPE" = "THEFT"      <- WRONG (double quotes = column name)
   Numeric values need no quotes: WHERE "YEAR" = 2020

3. BOOLEAN COLUMNS: "ARREST" and "DOMESTIC" are boolean columns. Filter them directly,
   e.g. WHERE "ARREST" = TRUE - never compare them to a string like = 'TRUE'.

4. DATES: "INCIDENT_DATE" is a timestamp column.
   - For a month/quarter/year range, prefer a half-open range over BETWEEN:
       WHERE "INCIDENT_DATE" >= '2024-07-01' AND "INCIDENT_DATE" < '2024-10-01'
   - Use EXTRACT(YEAR | MONTH | HOUR FROM "INCIDENT_DATE") to pull out a date part.

5. LOCATION NAMES: When the question refers to a district, community area or ward BY NAME,
   or asks for names in the output, JOIN the matching lookup table and use its name column.
   Never guess numeric codes for a named place.

6. MULTI-STEP LOGIC: Use CTEs (WITH clauses) for multi-step aggregations,
   year-over-year/period comparisons, or window-function pipelines. For window
   functions, always specify explicit PARTITION BY and ORDER BY clauses.

7. PERCENTAGES: Compute as ROUND(100.0 * numerator / NULLIF(denominator, 0), 2).

8. Only select columns relevant to the question. Do not add a LIMIT clause unless the
   question explicitly asks for a top-N or a specific number of rows.

9. NEVER use INSERT / UPDATE / DELETE / DROP / ALTER.

10. Return ONLY the SQL query, no markdown, no explanation.
    If the question cannot be answered with a SELECT, respond: INVALID_REQUEST
"""

_ONE_SHOT_EXAMPLE_V2 = """
=== EXAMPLE ===
Q: How many THEFT crimes were reported in 2024?
SQL: SELECT COUNT(*) AS theft_count FROM crime_incidents WHERE "CRIME_TYPE" = 'THEFT' AND "YEAR" = 2024;
"""

_FEW_SHOT_EXAMPLES_V2 = """
=== EXAMPLES ===
Q: How many THEFT crimes were reported in 2024?
SQL: SELECT COUNT(*) AS theft_count FROM crime_incidents WHERE "CRIME_TYPE" = 'THEFT' AND "YEAR" = 2024;

Q: What are the top 5 most common crime types?
SQL: SELECT "CRIME_TYPE", COUNT(*) AS crime_count FROM crime_incidents GROUP BY "CRIME_TYPE" ORDER BY crime_count DESC LIMIT 5;

Q: How many crimes were both domestic and resulted in an arrest?
SQL: SELECT COUNT(*) AS domestic_arrests FROM crime_incidents WHERE "DOMESTIC" = TRUE AND "ARREST" = TRUE;

Q: In 2023, which months had more than 5000 total crimes?
SQL: SELECT EXTRACT(MONTH FROM "INCIDENT_DATE") AS month, COUNT(*) AS crime_count FROM crime_incidents WHERE "YEAR" = 2023 GROUP BY month HAVING COUNT(*) > 5000 ORDER BY month;
"""

STAGE_PROMPTS_V2: dict[str, str] = {
    "stage1_simple": STAGE1_SIMPLE,
    "stage2_rules": STAGE2_RULES_V2,
    "stage3_one_shot": STAGE2_RULES_V2 + _ONE_SHOT_EXAMPLE_V2,
    "stage4_few_shot": STAGE2_RULES_V2 + _FEW_SHOT_EXAMPLES_V2,
}

# Which prompt set goes with which dataset file.
PROMPTS_BY_DATASET: dict[str, dict[str, str]] = {
    "evaluation_dataset_v1.csv": STAGE_PROMPTS,
    "evaluation_dataset_v2.csv": STAGE_PROMPTS_V2,
}


STAGE_INFO: dict[str, dict[str, str]] = {
    "stage1_simple": {
        "display_name": "Stage 1 — Simple",
        "description": "A single bare instruction, no rules, no examples.",
    },
    "stage2_rules": {
        "display_name": "Stage 2 — Rules",
        "description": "Adds explicit PostgreSQL rules: quoting, booleans, dates, "
                        "CTEs/window functions, percentages, safety, output format.",
    },
    "stage3_one_shot": {
        "display_name": "Stage 3 — One-shot",
        "description": "Stage 2's rules plus one worked example (question -> SQL).",
    },
    "stage4_few_shot": {
        "display_name": "Stage 4 — Few-shot",
        "description": "Stage 2's rules plus four worked examples covering distinct "
                        "query patterns (simple filter, aggregation, boolean filter, "
                        "date range).",
    },
}
