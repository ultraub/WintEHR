# CDS rule engine rework — design proposal

Status: proposal, December 2026. Follows the CDS Studio cleanup (PRs #432, #433).
Nothing here is built yet.

## 1. The problem

*(As of 2026-12-13. The visual path described here was retired in phase 3b;
the section stands as the record of what the design answered.)*

The Studio has two authoring paths that a learner can finish: write CQL by
hand, or build a condition tree in the Visual Builder. The CQL path is as
expressive as CQL. The visual path is a flat predicate list over nine data
sources (`patient.age`, `patient.gender`, `conditions`, `medications`,
`allergies`, `lab.value`, `vital.value`, `encounter.lastDate`,
`screening.gap`) with scalar operators, AND/OR/NOT grouping, and a Python
evaluator (`VisualServiceProvider`) that re-queries HAPI per hook call.

That vocabulary cannot say most of what clinical decision support actually
says. It has no notion of an event (a lab result has a value *and* a date
*and* a status), no relationship between two events, no counts or trends,
no reference point other than "now", and no access to the hook context
(what is being ordered). The December 2026 live check also showed the
Python evaluator and the builder drifting apart: the builder offered
operators the evaluator did not implement correctly (`in` on a set), the
evaluator accepted shapes the builder could not display (`contains`), and
four of the seeded examples had never fired.

## 2. What people build with CDS

Grouped by the primitive each one needs. Codes are given as examples of the
ValueSets a rule would reference.

| Family | Example rule | Needs |
|---|---|---|
| Screening and prevention gaps | Age 50–75, no colonoscopy in 10 years and no FIT in 1 year | eligibility predicates; **absence of an event in a window**; several event kinds (Procedure, Observation, Immunization) |
| Lab monitoring | Latest HbA1c ≥ 9; potassium not checked in 6 months while on an ACE inhibitor; eGFR fell > 25 % between the last two results | **latest / earliest selection**; value with unit; absence-while-on-therapy; **trend between two results** |
| Medication safety | Beers-list drug at age ≥ 65; NSAID with CKD stage ≥ 3; two active anticoagulants; opioid prescribed for > 7 days; allergy to the class being prescribed | drug class membership (ingredient, ATC); condition + medication **conjunction**; **count** of active items in a class; duration of an order; **hook context** (the draft order) |
| Chronic disease management | Hypertension on the problem list, last two systolic readings ≥ 140, no antihypertensive active | component values (BP systolic); "last N" aggregation; absence of a therapy |
| Follow-up and transitions | Discharged within 7 days with no follow-up encounter scheduled; new diabetes diagnosis within 30 days and no retinal exam ordered | **window relative to another event** (after discharge, after diagnosis); planned-status resources (Appointment, ServiceRequest) |
| Order-time checks | Duplicate CBC ordered within 24 hours; contrast CT without a creatinine in 30 days; drug–drug interaction between the draft order and active meds | `order-select` / `medication-prescribe` context; event-in-window; cross-reference draft order against history |
| Utilisation | ≥ 3 emergency visits in 6 months; ≥ 2 no-shows in 90 days | **count** of events in a window with a class filter |

Every family needs the same small set of primitives, which the current
builder lacks:

1. **Event sets** with a kind, a code filter (ValueSet or catalog pick), a
   status filter, and a time window. Kinds: Condition, Observation (with
   component), MedicationRequest / MedicationStatement, Procedure,
   Immunization, Encounter, AllergyIntolerance, ServiceRequest, Appointment,
   DiagnosticReport.
2. **Selectors** over an event set: exists, not exists, count ≥ n, latest,
   earliest, max, min, first-vs-last (trend).
3. **Value predicates** on a selected event: numeric compare with unit, code
   compare, component (BP systolic / diastolic).
4. **Temporal relationships**: window relative to now ("within the last 6
   months"), relative to another selected event ("within 30 days after the
   diagnosis"), and absence ("no X since Y").
5. **Hook context** as an event source: draft orders for `order-select`,
   the medication being prescribed for `medication-prescribe`.
6. **Named results** usable in the card: "latest HbA1c" shows its value and
   date in the summary; severity picked by a threshold table.
7. **Explanation**: for a test patient, which block was true, with the
   actual values.

## 3. Options for where the rules run

**A. Grow the Python evaluator.** Add the primitives above to
`VisualServiceProvider`. Fully in our control; explanations are easy
(every block logs its actual value today). Cost: a second rule language
next to CQL with its own semantics, a second query planner, and a second
set of bugs (B22 and B23 were both of this kind). The visual and CQL paths
stay two products.

**B. Compile the visual rule to CQL and run it through the existing bridge.**
The builder edits a rule model; a compiler emits a CQL Library; the
existing materialise / validate / deploy / `$apply` path does the rest. One
runtime, one semantics, and the learner can open "Show CQL" at any point
and see what their blocks mean, which is the pedagogical arc the platform
wants (visual first, then CQL). Data requirements for prefetch come from
the same compiler. Cost: `$apply` latency on HAPI (unmeasured; the seeds
take ~100 ms on the Python path), compile errors must map back to blocks,
and per-block explanations need `Library/$evaluate` (HAPI's clinical
reasoning module exposes it; not yet verified on this build).

**C. Both.** Keep the Python evaluator as the "explain" engine and compile
to CQL for runtime. Two engines that must agree; this is the drift we just
cleaned up.

**Recommendation: B.** The things that make the visual path weak are
things CQL already has (intervals, `Last`, `Count`, `during`, `after`,
`starts`). Writing them a second time in Python buys nothing but a second
place for the semantics to disagree. The Python evaluator stays until the
compiler covers everything the current nine sources do, then it is
retired.

## 4. The rule model

The builder stops editing the raw condition tree and edits a **rule
document** (JSON, stored in the same `conditions` column with a
`"rule_version": 2` marker so old rows stay readable). Sketch:

```json
{
  "rule_version": 2,
  "sets": {
    "A1c": { "kind": "Observation", "codes": {"valueset": "http://…/ValueSet/hba1c"},
             "status": ["final", "amended"], "window": {"last": 2, "unit": "years"} },
    "ACEi": { "kind": "MedicationRequest", "codes": {"valueset": "http://…/ValueSet/ace-inhibitors"},
              "status": ["active"] },
    "Potassium": { "kind": "Observation", "codes": {"catalog": {"system": "http://loinc.org", "code": "2823-3"}} }
  },
  "named": {
    "LatestA1c": { "select": "latest", "of": "A1c" }
  },
  "when": { "all": [
    { "exists": "ACEi" },
    { "not": { "exists": "Potassium", "window": { "last": 6, "unit": "months" } } }
  ]},
  "card": {
    "summary": "Potassium not checked in 6 months on an ACE inhibitor",
    "detail": "Last HbA1c {LatestA1c.value} on {LatestA1c.date}.",
    "indicator": [ { "when": { "gt": ["LatestA1c.value", 9] }, "then": "critical" }, { "else": "warning" } ],
    "suggestions": [ { "label": "Order potassium", "order": { "kind": "ServiceRequest", "code": {"system": "http://loinc.org", "code": "2823-3"} } } ]
  }
}
```

Block vocabulary, each with its CQL target:

| Block | CQL it compiles to |
|---|---|
| set with kind + codes + status | `define "A1c": [Observation: "HbA1c"] O where O.status in {'final','amended'}` |
| window relative to now | `… and O.effective during Interval[Today() - 2 years, Today()]` |
| window relative to another set | `… where E.period starts within 30 days after start of "Diagnosis".onset` |
| exists / not exists / count ≥ n | `exists "A1c"`, `not exists …`, `Count("EDVisits") >= 3` |
| latest / earliest / max / min | `Last("A1c" O sort by effective)`, `Max("Systolic" S return S.value)` |
| trend | `(Last(...)).value - (First(...)).value` |
| value predicate with unit | `"LatestA1c".value >= 9 '%'` |
| component | `singleton from (O.component C where C.code ~ "Systolic").value` |
| hook context | `define "DraftOrders": [ServiceRequest] where status = 'draft'` fed from the hook's `context.draftOrders` via prefetch |
| named result in card text | `define CardDetail: 'Last HbA1c ' + ToString("LatestA1c".value) + …` |
| indicator table | `define Indicator: case when … then 'critical' else 'warning' end` (new dynamicValue on the action) |

Everything the current builder can say maps onto this: `patient.age >= 65`
becomes `AgeInYears() >= 65`; `conditions == 433144002` becomes a set over
`[Condition: code]` with `exists`; `screening.gap olderThanDays 1095`
becomes `not exists` with a window. A one-shot migration rewrites the five
seeds and any existing rows; rows that cannot be migrated are flagged, not
dropped.

## 5. What the builder looks like

Sentence-style blocks rather than a form per predicate. Each set is a card
the learner names ("ACE inhibitor orders") with a kind picker, a code
source (ValueSet composer or catalog search, both already built), a status
chip row, and an optional window. The `when` area composes
exists / count / value tests over the named sets, with "relative to
[set]" on any window. The card step gets a palette of named results to
drop into text and a severity table.

Two things the current wizard lacks that this makes cheap:

- **Show CQL** on every step: the compiled Library, read-only, updated as
  blocks change. Validate uses the existing endpoint.
- **Test with explanation**: the Test step runs the Library for the chosen
  patient and shows each named define with its value (via
  `Library/$evaluate`, to be verified) so "why did this not fire" has an
  answer.

Starter templates become rule documents and cover one rule from each
family in §2.

## 6. Phasing

| Phase | Deliverable | Proves |
|---|---|---|
| 0. Spike (1–2 days) | Hand-compile the five seeds to CQL; run both paths against dev; measure `$apply` latency; try `Library/$evaluate` on HAPI 8.8 | B is viable; whether explanations are free or need a workaround |
| 1. Compiler | `rule_model.py` (schema + validation), `rule_compiler.py` (model → CQL + data requirements), golden-file tests per block; "Show CQL" tab in the wizard reading the compiler's output; deploy path treats a v2 rule as a CQL service | Every block has a known, tested CQL meaning |
| 2. Builder | Set cards, selectors, windows (incl. relative), hook-context sets, named results in the card step, severity table; templates rewritten; seed migration script | A learner can build each family in §2 without writing CQL |
| 3. Explain and retire | Test step with per-define values; cohort preview ("which demo patients would fire"); Python evaluator removed once no ACTIVE row is v1 | One engine |

Phase 0 is the only step that can change the recommendation; if `$apply`
is too slow for `order-select` (fires on every keystroke in the composer)
the answer is caching compiled ELM per Library, not a second engine.

## 7. Decisions (2026-12-13)

1. **CQL exposure: both.** "Show CQL" is read-only on every step; "Eject
   to CQL" copies the compiled Library into a new CQL-type service and
   leaves the visual rule editable. One way only; there is no CQL-to-blocks
   parser.

2. **Hook context: the `$apply` `data` parameter, which the bridge already
   uses.** `cql_bridge.py` sends `context.draftOrders` as the `data` Bundle
   and spike #126 proved HAPI merges it with server data, so a CQL retrieve
   such as `[ServiceRequest] where status = 'draft'` sees the in-progress
   order with no special parameters. The compiler emits a "draft orders"
   set kind per hook (`ServiceRequest` for `order-select`,
   `MedicationRequest` for `medication-prescribe`) and nothing runs in
   Python. Rejected: evaluating the draft in Python and passing booleans
   (a second engine for the one case that matters most at order time).

3. **Drug classes: ATC, mapped from RxNorm through the OMOP vocabulary
   already on the box.** HAPI holds ATC (7,000 codes) and RxNorm (123,000)
   as flat CodeSystems with no hierarchy, and `$expand` with an `is-a`
   filter fails on this build (Hibernate Search is off), so neither can
   expand a class by itself. ATC's hierarchy is its code string (`C03AA03`
   ⊂ `C03AA` ⊂ `C03A` ⊂ `C03` ⊂ `C`), which prefix matching gives for
   free. The missing link is RxNorm clinical drug → ATC class. **OMOP is
   one source for it, never a requirement**: the OMOP sync module is an
   optional compose profile and most deployments will not run it.

   The mapping lands in one table, `terminology.drug_class` (RxNorm code →
   ATC code, plus a `source` column), filled by a terminology job that
   tries sources in order and records which one it used:

   | Source | When it applies | Coverage |
   |---|---|---|
   | OMOP `cdm.concept_ancestor` | the `omop` profile is enabled and the `omop` database answers (417,339 ATC-ancestor rows over RxNorm drugs on the dev box; RxNorm 310798 "Hydrochlorothiazide 25 MG Oral Tablet" → `C03AA03` … `C`) | full: clinical and branded drugs, ingredients |
   | UMLS, already downloaded by the terminology job | `MRCONSO` carries both the RxNorm ingredient atom and the ATC atom under one CUI, which gives ingredient → ATC with the files the job has today; reading `MRREL` `has_ingredient` rows for `SAB=RXNORM` (an optional extra step, ~4 GB more download) extends it to clinical and branded drugs | full with MRREL; ingredient-level without |
   | none | neither available | the "drug class" picker is hidden; the composer still offers catalog search and manual codes, and the Command Center readiness card says what to enable |

   The ValueSet composer gains a "drug class" picker that expands an ATC
   prefix to RxNorm codes through that table; the compiler never sees ATC
   at all, since the ValueSet holds the RxNorm codes the data carries. The
   readiness card reports the source and row count so a deployment knows
   which tier it has. No code path outside the job imports anything from
   the OMOP module. Scope: phase 2, since medication-safety rules are the
   second-largest family.

4. **Units: infer from the data, show, let the author override.** The lab
   catalog carries no unit, but the Observations do (`%` for HbA1c on the
   box). At authoring time, one query for the chosen code returns the
   predominant unit, which the builder shows as an editable chip beside the
   value. The compiler emits `ConvertQuantity(O.value, '<unit>') >= N
   '<unit>'`, so UCUM-convertible units (mg vs g, mmol/L vs mol/L) still
   compare and a non-convertible mismatch (mg/dL vs mmol/L) yields null and
   the rule stays quiet rather than comparing bare numbers. The Test step's
   explanation shows the unit it found so a quiet rule is diagnosable.
   Rejected: asking the author for a unit with no default (friction and
   typos) and comparing bare numbers (silently wrong across units).

### Coded MedicationRequest retrieves (phase 2 finding)

`[MedicationRequest: "code"]` is pathological on HAPI 8.8.0-1: the engine
fetches every MedicationRequest on the server and filters in memory. Measured
on wintehrdev, one patient with 3 orders, 10,195 on the server, warm:

| Shape | Time |
|---|---|
| `[MedicationRequest]` | 55 ms |
| `[MedicationRequest: "code"]` | 7,100 ms |
| `[MedicationRequest] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "code"` | 80 ms |
| `[Observation: "code"]`, `[Condition: "code"]`, every other kind | 50–90 ms |

The coded retrieve is the fast form for every other kind, so the compiler
moves the code filter into the where clause for `MedicationRequest` and
`MedicationStatement` only (`_CODE_IN_WHERE` in `rule_compiler.py`). The
same measurement found a hidden cost of the `$apply` bridge's 30 s timeout:
the Test step reports it as a blank "Execution error", and one such run drove
HAPI into its 3 GB heap limit. Keep a time budget per rule in mind for phase 3.

## Status

| Phase | State | Where |
|---|---|---|
| 0 spike | done 2026-12-13 | §8 |
| 1 model + compiler + Show CQL | merged (#435) | `backend/api/cds_studio/rule_model.py`, `rule_legacy.py`, `rule_compiler.py`; `POST /api/cds-visual-builder/rules/compile`; `RuleCQLPreview.jsx`; golden tests in `backend/tests/api/cds_studio/golden/` |
| 2 builder on the rule model | merged (#438) | `rule-based` service type (`runs_on_cql`), `compile_rule_document` on create/update, `RuleBuilder.jsx` + `ruleModel.js`, wizard default type, ACE-inhibitor/potassium template |
| 3a explain, cohort, deploy smoke test, seeds as rule documents, start-up migration of condition trees | merged (#439) | `CQLBridge.evaluate`, `_explain` / `preview_cohort` / `_refuse_deploy_if_rule_cannot_evaluate` in `visual_builder_service.py`, `Check 1..n` defines in the compiler, `seed_reconcile.migrate_legacy_condition_trees` + `materialize_rule_services`, `RuleExplanation.jsx`, `CohortPreview.jsx` |
| 3b retire the Python evaluator and the condition builder UI | in review | `visual_service_provider.py`, `ConditionBuilder.jsx` and the `vb-*` PlanDefinitions deleted; `normalize_service_type` / `rule_from_conditions` convert old ids and payloads; `seed_reconcile` sets what it cannot convert INACTIVE |

## 8. Phase 0 spike results (2026-12-13, wintehrdev)

Hand-compiled CQL twins of the five seeds (`cds-rule-engine-spike/*.cql`,
runner `spike_run.py`) were deployed through the normal Studio path and
fired next to the visual seeds for 22 Synthea patients (the 20 oldest plus
the CKD and hypertension index patients), 110 pairs in all.

**Agreement.** 0 disagreements once the twins were right. The A1c twin
first agreed for the wrong reason: a `sort by (effective as FHIR.dateTime)`
threw "DateTimeType is not comparable" inside the engine, `$apply`
swallowed it and returned no cards, and the visual seed also returned none
because no demo patient has an HbA1c ≥ 9. **`$apply` hides evaluation
errors.** The compiler's deploy step must run `Library/$evaluate` for a
sample patient and refuse to deploy on an `evaluation error` parameter;
the Test step must show it.

**Explanations.** `Library/$evaluate` works on this HAPI (8.8.0-1, CR
module on): it returns every define as a `Parameters` entry — booleans,
strings, quantities (`LatestA1cValue = 3.91 '%'`), and resource lists one
part per resource — and takes an `expression` parameter to limit the
output. Cost ≈ one `$apply`. This is the "why did it fire" view for free.

**Latency** (warm, per hook call, bridge included; the visual path is
100–150 ms on everything):

| Retrieve shape in the CQL | Warm median | Note |
|---|---|---|
| `[Condition: "CKD3"]` (code-filtered) | 70 ms | faster than the Python path |
| `[Observation: "HbA1c"]` + status filter + `Last(… sort by …)` | 350 ms | over the 10 oldest patients |
| `[Observation: "HbA1c"] O where <bounded window>` | 390 ms | all A1c results fetched, filtered in memory |
| `[Encounter] E where <bounded window>` | 650 ms | all 337 encounters fetched |
| `[MedicationRequest] M where M.status = 'active'` | 640 ms median; 1.2 s at 83 orders, 2.9 s at 539 | pages through every order |
| cold (first call after deploy) | 0.6–3.5 s | ELM compile; once per Library per JVM |

**The date-range optimisation is a trap on this HAPI.** A window written
as `O.effective during W`, `(O.effective as FHIR.dateTime) during W` or
`… in W` is folded by cql-to-elm into a HAPI date search, and on
hapi:v8.8.0-1 that search throws `ClassCastException` inside the engine
(`SearchTask: Failed during search loading`). `$apply` turns it into "no
cards" and `$evaluate` into an `evaluation error` parameter, in ~50 ms,
which is what an earlier draft of this section mistook for a 5× speed-up.
The bounded form `<date> same or after start of W and <date> same or
before end of W` compiles, is correct (119 of 265 A1c results, the same
count as the direct search) and is what the compiler emits. The compiled
twins of the five seeds, run the same way as the hand-written ones,
agreed on all 110 pairs with a median of 417 ms against 126 ms for the
Python path.

Consequences for the compiler:

1. Emit every time window in the bounded form above on the retrieve's own
   date property (`effective` for Observation, `period.start` for
   Encounter, `authoredOn` for MedicationRequest, `onset` for Condition,
   `performed` for Procedure, `occurrence` for Immunization). Never
   `during` / `in` on a retrieve alias; the golden tests pin this.
2. Status cannot be a search filter in CQL, so an unfiltered retrieve
   pages through every match and the cost was HAPI's page size, not the
   filter. Measured on wintehrdev with the compiled seeds (10 oldest
   patients, warm):

   | Seed | page size 20 | page size 200 | Python path |
   |---|---|---|---|
   | hypertension-followup (`[Encounter]` + window) | 688 ms | 363 ms | 176–331 ms |
   | elderly-medication-safety (`[MedicationRequest]` + status) | 704 ms | 280 ms | 228–268 ms |
   | a1c-poor-control (`[Observation: A1c]` + status + sort) | 659 ms | 200 ms | 211–220 ms |
   | diabetes-screening (`[Observation: A1c]` + window) | 387 ms | 177 ms | 163–243 ms |

   `hapi.fhir.default_page_size` is now 200 in `docker-compose.yml`. With
   it the compiled path is in the same band as the Python evaluator, so
   the builder does not need to force a window on medication sets; a
   window stays a clinical choice, and the Test step still reports the
   measured time. A newer HAPI may also fix the date-range search (above).
3. Cold compiles after deploy: warm the Library with one `$evaluate`
   as the last deploy step (also the smoke test from "Agreement").
4. `order-select` fires per keystroke in the composer; with page size
   200 every seed is in the 180–360 ms band. The builder's Test step
   reports the measured time so the author sees it.

**Verdict.** Option B stands. Nothing found needs a second engine. The
costs (silent errors, the date-range trap) are compiler and deploy-step
rules, listed above; the latency gap on unbounded retrieves was HAPI's
page size and is closed by the compose change in item 2. Phase 3
re-measures on the migrated seeds before the Python evaluator retires.
Fixtures removed; the box is clean.
