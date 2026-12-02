# Results

## 1. Evaluation framework

Performance was assessed on a hand-crafted benchmark of 100 natural-language questions paired with
ground-truth SQL, stratified as 30 Easy (single-table aggregations such as COUNT/SUM), 40 Medium
(JOINs, GROUP BY with HAVING, temporal range analysis), and 30 Hard (window functions, CTEs, complex
date arithmetic). The benchmark targets the normalized `chicago_crime_new` PostgreSQL schema
(`crime_incidents` fact table plus `district_names`, `community_area_names` and `ward_names` lookup
tables; 1,586,652 incident rows at the time of the runs) and is stored in `evaluation_dataset_v2.csv`.
Four questions (ids 4, 14, 22, 63) are reserved as the worked examples inside the one-shot and
few-shot prompts and are never scored, so every run scores **96 questions (27 Easy, 39 Medium, 30 Hard)**.

Three metrics were used. 
1. **Execution Accuracy (EX)** is the percentage of queries whose result set
matches the ground truth (pre-set goal: 85%). 
2. **Valid SQL Rate (VSR)** is the percentage of questions for
which the agent produced a syntactically valid, executable query; a question for which no query was
produced counts as invalid (pre-set goal: 95%). 
3. **Synthesis Quality (SQ)** is the mean Likert score
(1-5) of the agent's plain-English answer (pre-set goal: >= 4.0).

No external baselines were run (no rule-based lexical matcher, no third-party zero-shot system). The
comparison here is internal and controlled: two agents built on the same model, the same schema and the same four prompt variants. 


1. **agent_1** is the simple pipeline (`schema fetch -> generate SQL -> run -> summarize`), with no relevance check, no validation and no retry. 


2. **agent_2** is the full pipeline
(relevance check, `EXPLAIN`-based validation, up to 3 regeneration attempts). 

Each agent was run on all
four prompt stages (`stage1_simple`, `stage2_rules`, `stage3_one_shot`, `stage4_few_shot`) **five times**,
giving 2 agents x 4 stages x 5 runs = 40 runs and 3,840 scored answers. All figures below are the mean
and standard deviation over the five runs. The model is `openai/gpt-oss-120b` on Groq at temperature 0.

Evaluation proceeded in four stages: (1) query execution of the agent SQL and the ground-truth SQL
against PostgreSQL in a read-only session with a 30-second per-query timeout; (2) result comparison;
(3) metric grading; and (4) error categorization by failure type and difficulty tier. EX is reported
three ways: **EX hard** (strict JSON identity), **EX relational** (equality of value multisets,
ignoring column names, column and row order, and 2-decimal precision), and **EX hybrid** (EX relational,
or else judged equivalent, see section 6). Result sets are compared in full (up to 1,000 rows).
SQ was graded by an LLM judge (Claude Sonnet 5.5) following a written rubric (`judge_rubric.py`), with
a numeric-groundedness check and a manual audit described in section 6. No inter-annotator or
human-judge agreement statistics were collected.

## 2. Overall performance

Mean ± SD over 5 runs (96 questions per run).

| Agent | Prompt stage | VSR % | EX hard % | EX relational % | **EX hybrid %** | SQ (1-5) |
|---|---|---|---|---|---|---|
| agent_1 | stage 1 simple | 63.3 ± 3.6 | 5.4 ± 1.4 | 49.4 ± 3.7 | 59.8 ± 3.9 | 3.51 ± 0.14 |
| agent_1 | stage 2 rules | 98.3 ± 0.9 | 27.5 ± 2.8 | 79.2 ± 0.7 | 93.8 ± 1.3 | 4.89 ± 0.04 |
| agent_1 | stage 3 one-shot | 98.5 ± 0.6 | 28.5 ± 0.9 | 81.0 ± 0.9 | 93.8 ± 0.7 | 4.90 ± 0.02 |
| agent_1 | stage 4 few-shot | 98.8 ± 0.9 | 30.0 ± 0.9 | 84.0 ± 0.6 | 93.3 ± 0.9 | 4.90 ± 0.03 |
| agent_2 | stage 1 simple | 91.7 ± 0.0 | 11.9 ± 1.2 | 72.5 ± 1.2 | 87.3 ± 0.5 | 4.63 ± 0.01 |
| agent_2 | stage 2 rules | 91.7 ± 0.0 | 23.1 ± 0.9 | 72.7 ± 0.9 | 87.5 ± 0.0 | 4.61 ± 0.03 |
| agent_2 | stage 3 one-shot | 91.7 ± 0.0 | 21.2 ± 1.7 | 74.2 ± 0.9 | 87.5 ± 0.0 | 4.61 ± 0.03 |
| agent_2 | stage 4 few-shot | 91.7 ± 0.0 | 27.7 ± 1.2 | 79.0 ± 0.5 | 87.5 ± 0.0 | 4.61 ± 0.03 |

**Goals (EX >= 85%, VSR >= 95%, SQ >= 4.0).** agent_1 with any rule-based prompt (stages 2-4) meets all
three (EX hybrid 93-94%, VSR 98-99%, SQ 4.9). agent_2 meets EX (87.5%) and SQ (4.6) but **misses the VSR
goal** (91.7%) at every stage, because its relevance checker rejects 8 of the 96 questions (section 5).
agent_1 with the bare stage-1 prompt misses all three. Judged on EX relational alone, no configuration
reaches 85% (best: agent_1 stage 4, 84.0%).

## 3. Effect of the prompt stage

- **Rules are the big step; examples add little.** For agent_1, moving from the bare prompt to explicit
  rules raises VSR from 63% to 98% and EX hybrid from 60% to 94%. One-shot and few-shot examples then
  add at most 1-5 points of EX relational (79.2 -> 81.0 -> 84.0) and nothing measurable to EX hybrid
  (93.8, 93.8, 93.3: within one standard deviation).
- **Few-shot helps strict matching most.** EX hard rises from 27.5% (rules) to 30.0% (few-shot) for
  agent_1 and from 23.1% to 27.7% for agent_2: examples make the agent copy the reference style (column
  names, scale, ordering), not become more correct.
- **Why stage 1 fails.** 176 of its 480 agent_1 answers (37%) did not execute. The bare prompt gives
  no quoting rule, so the model writes upper-case identifiers unquoted and PostgreSQL folds them to
  lower case: `column "incident_date" does not exist` (35 times), `ci.district does not exist` (30),
  `ci.community_area does not exist` (26), `ci.ward does not exist` (14), `location_risk_category`
  (10), `block` (10). With no retry, agent_1 cannot recover; agent_2 can (below).
- **Stage 1 is not a fair "no prompt engineering" floor for agent_2.** agent_2 recovers 28 points of VSR
  at stage 1 (63% -> 92%) and 27 points of EX hybrid (60% -> 87%), largely through its retry loop.

## 4. Per-tier results

EX hybrid % / VSR % / SQ (mean over 5 runs). Tier sizes after removing the 4 reserved ids: Easy 27,
Medium 39, Hard 30.

| Agent | Stage | Easy (27) | Medium (39) | Hard (30) |
|---|---|---|---|---|
| agent_1 | 1 simple | 63 / 63 / 3.52 | 56 / 62 / 3.46 | 61 / 66 / 3.59 |
| agent_1 | 2 rules | 100 / 100 / 5.00 | 93 / 100 / 4.99 | 89 / 95 / 4.65 |
| agent_1 | 3 one-shot | 99 / 99 / 4.97 | 93 / 99 / 4.97 | 90 / 97 / 4.73 |
| agent_1 | 4 few-shot | 100 / 100 / 5.00 | 91 / 99 / 4.92 | 90 / 97 / 4.79 |
| agent_2 | 1 simple | 96 / 96 / 4.85 | 82 / 87 / 4.49 | 86 / 93 / 4.63 |
| agent_2 | 2 rules | 96 / 96 / 4.85 | 82 / 87 / 4.47 | 87 / 93 / 4.57 |
| agent_2 | 3 one-shot | 96 / 96 / 4.85 | 82 / 87 / 4.49 | 87 / 93 / 4.55 |
| agent_2 | 4 few-shot | 96 / 96 / 4.85 | 82 / 87 / 4.47 | 87 / 93 / 4.57 |

Accuracy falls with difficulty for agent_1 (100% -> 93% -> 89% at stage 2), the expected pattern. For
agent_2 the Medium tier is the weakest because 5 of the 8 relevance rejections are Medium questions.

## 5. What the validation-and-retry loop actually does

The two agents differ in two ways at once: the relevance gate and the validate/retry loop. Separating
their effects (stages 2-4, which are the realistic configurations):

| | agent_1 | agent_2 |
|---|---|---|
| Questions that got a query | 96 / 96 | 88 / 96 (8 rejected) |
| Of the queries produced, executed without error | 98.5% | 100.0% |
| EX hybrid among queries produced | 93.6% | 95.5% |
| EX hybrid over all 96 questions | 93.6% | 87.5% |

- **The retry loop works.** Of 1,760 attempted queries across the 20 agent_2 runs, 174 (9.9%) failed
  `EXPLAIN` on the first attempt; all 174 were recovered, none exhausted the 3-attempt limit, and every
  executed query was valid (VSR on attempted queries: 100% vs 98.5% for agent_1). Net gain in EX hybrid
  on the questions it answers: about +2 points. For agent_1 stages 2-4, 19 of 1,440 queries failed to
  execute, 15 of them one error (`round(double precision, integer) does not exist`, which a retry would fix).
- **The relevance gate costs more than the loop gains.** The same 8 questions are rejected in all 20
  agent_2 runs (`Relevance: Rejected - missing action verb or data context`), costing 8.3 points of VSR
  and EX over the full question set:

  | id | Tier | Question |
  |---|---|---|
  | 28 | Easy | List all distinct location risk categories. |
  | 35 | Medium | What is the arrest rate for each crime category? |
  | 37 | Medium | Which 5 districts (by name) have the highest number of arrests? |
  | 42 | Medium | Which districts (by name) had more than 20000 crimes in 2024? |
  | 44 | Medium | Which year had the highest number of homicide offenses? |
  | 62 | Medium | Which community areas (by name) had more than 5000 property crimes? |
  | 95 | Hard | Which crime clearance bucket has the highest proportion of crimes resulting in an arrest? |
  | 96 | Hard | Which ward (by name) had the single highest number of weapon crimes in any one year? |

  These are all in-scope questions that the keyword heuristic rejects (no listed action verb such as
  "list", "show", "how many"; "which ... had" and "what is the ... rate" are not on the list).
  Because rejection is deterministic, the SD across runs is 0.0 for agent_2's VSR.
- **Net result:** on this benchmark the simple agent outperforms the full agent overall (EX hybrid
  93.6% vs 87.5%, VSR 98.5% vs 91.7%) with the rule-based prompts. Fixing the relevance heuristic
  would let agent_2 keep its higher validity and likely overtake agent_1; this benchmark does not test
  that. The agents therefore cannot be used to attribute the gap to validation alone.

Failure breakdown, mean questions per run with EX hybrid = 0 (96 questions):

| Agent | Stage | No query (rejected) | Query failed to execute | Executed, wrong result |
|---|---|---|---|---|
| agent_1 | 1 simple | 0 | 35.2 | 3.4 |
| agent_1 | 2 rules | 0 | 1.6 | 4.4 |
| agent_1 | 3 one-shot | 0.4 | 1.0 | 4.6 |
| agent_1 | 4 few-shot | 0 | 1.2 | 5.2 |
| agent_2 | 1-4 (all) | 8.0 | 0 | 4.0-4.2 |

Executed-but-wrong queries (4-5 per run, about 5% of questions) are the same for both agents and
neither stage nor retry removes them: the dominant causes are a different interpretation of an
ambiguous question (e.g. "how many distinct districts reported at least one crime in each year" answered
as one overall figure instead of a per-year count, 5 distinct cases), different logic for "districts with
zero homicide offenses" (23 vs 3), returning all 50 wards or only one ward where the reference returns
the top 5, and one share computed against the top-10 subtotal instead of total crimes.

## 6. Scoring method and audit

All scoring code and data are in the repository; nothing is hidden in the numbers above.

**VSR, EX hard, EX relational** are deterministic (`score_benchmark.py`). Each distinct SQL string is
executed once, in a read-only session, and reused across files. A question with no SQL counts as
invalid for VSR and as a miss for EX. Two empty result sets count as equal.

**EX hybrid** adds a judged fallback (`judge_results.py`, rubric in `judge_rubric.py`) for the rows
where the agent query executed but EX relational failed. These are 314 rows for agent_1 and 328 for
agent_2 (642 of 3,840, or 142 distinct query-result pairs). The judge decides whether the agent result
carries the same information as the ground truth. It **accepted 119 pairs (473 rows)** and rejected 23
(169 rows).

- *Accepted* means the agent returned the same rows and values with only presentation differences: an
  extra supporting column (a count next to a percentage), a missing supporting column when the question
  only asks "which", the same quantity as a fraction rather than a percent (0.25 vs 25.00), or labels in
  another form (weekday names vs 0-6, `Q1` vs `1`, `2024-01` vs `1`).
- *Rejected* means a material difference: empty result (2 pairs), a single figure instead of a
  per-year series (5), different zero-homicide counts (7), the full ranking instead of the top 5 (3),
  only the top 1 instead of the top 5 (4), 13 vs 15 districts (1), a different denominator (1).
- Every grade and its one-line reason is in `grades.json` for audit. **This judge is deliberately
  liberal about presentation**: it adds 8-15 points over EX relational. EX relational is the
  conservative figure and is reported alongside it everywhere.
- Before grading, the 20-row preview that the first scoring pass compared was found to mislabel
  equivalent long results (different sort order) as wrong; results are now compared in full.

**SQ** is the judged 1-5 score of the answer text against the rows the agent's query returned (not
against the ground truth), using the rubric in `judge_rubric.py`. 987 distinct (question, result,
answer) triples needed a judgment; identical triples across files share one grade.
- Answers with no query, or an errored query reported as "no results", score 1 by rule
  (`judge_results.py: rule_sq`), which is why agent_2's rejections lower its SQ.
- For the rest, every figure in the answer was checked mechanically against the result rows and
  against derived values (sums, differences, shares, row counts, rounding). The 103 answers with a
  figure that could not be traced were read in full. The defects found, by distinct answer: an invented unit ("arrests per 1,000
  residents", 7 answers, score 2); a wrong top-5 total (≈71-73k vs 77,384, 17 answers, scores 2-3);
  miscounted rows (55 wards vs 50, 2 answers; 71 or 73 community areas vs 74, 2 answers; "all 78"
  areas, 1 answer; an annual domestic total of 46,388/46,828 vs 47,608, 2 answers; scores 2-3); a loose
  characterization (3 answers, score 4); and ranking tables that elide rows (36 answers, score 4).
- The remaining 884 answers, whose figures all traced, were scored 5 after a random audit of 62
  (one per question where possible): none deserved a lower score except the one already caught by the
  rules above.
- Resulting distribution over the 3,840 answers: agent_1 1,676 fives, 28 fours, 7 threes, 12 twos,
  197 ones; agent_2 1,713 fives, 18 fours, 6 threes, 22 twos, 161 ones. Almost all ones are rule-based
  scores for questions with no query or an errored query.

## 7. Limitations

- **SQ has a ceiling effect.** Scores are near 5 whenever a query succeeded, so SQ mostly measures
  whether a query ran, not the quality of the prose. It cannot separate the prompt stages for agent_1
  (4.89-4.90).
- **The judge is a single model and the SQ pass was partly rule-based.** Only a 62-answer sample of the
  answers whose figures all traced was read, and no human-versus-judge agreement was measured. A
  reviewer should hand-check a sample of `grades.json`.
- **Same-family confounds were avoided but not eliminated.** The judge (Claude) is not the evaluated
  model (gpt-oss-120b), which removes self-preference, but it is still an LLM.
- **Five runs at temperature 0 are nearly identical.** SDs are small (agent_2 VSR is exactly 0.0),
  so the repeats confirm stability against Groq nondeterminism rather than adding independent samples;
  the effective sample is 96 questions.
- **The two agents differ in two components** (relevance gate and validation loop), so the comparison
  in section 5 is a decomposition by measurement, not a controlled single-factor ablation.
- **Live database.** Counts reflect the database at run time (1,586,652 rows; incidents from
  2020-01-01 to 2026-09-27). Rerunning later against refreshed data will change the ground-truth values.
- **Schema exposure.** The LLM saw only the four task tables; `predictions` and `alembic_version` were
  hidden from the prompt.

## 8. Reproducing these results

```bash
# 1. run the 40 runs (writes results/agent1|agent2/{stage}_run{k}.csv)
python experiment_runner.py                       # --workers 8 by default

# 2. deterministic scoring (read-only DB session)
python score_benchmark.py

# 3. judged metrics: grades.json is included, so just apply it
python judge_results.py --mode apply
#    to regenerate the grades with the API instead (needs a key; move grades.json aside first)
mv grades.json grades.reference.json
python judge_results.py --mode export
ANTHROPIC_API_KEY=... python judge_results.py --mode api
python judge_results.py --mode apply

# 4. tables
python aggregate_results.py
```

Files: `evaluation_dataset_v2.csv` (questions and reference SQL), `prompt_stages.py` (prompts),
`sql_agent_pipeline.py` (agents), `experiment_runner.py`, `score_benchmark.py`, `judge_results.py`,
`judge_rubric.py`, `grades.json` (every judge grade with its reason), `aggregate_results.py`,
`aggregate_results.json` (the numbers above), `results/` (all 40 scored run files).
