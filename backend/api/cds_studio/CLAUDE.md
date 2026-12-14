# CDS Studio — module reference

The CDS authoring surface: a visual builder (condition tree **or** CQL text),
a student-authored ValueSet composer, and the artifact pipeline that turns a
saved service config into a deployed FHIR `PlanDefinition` HAPI can `$apply`.

**Inherits** root + `backend/CLAUDE.md` + `backend/api/CLAUDE.md` patterns
(HAPI-FHIR-is-the-store, backend-as-proxy, async everywhere, env-driven URLs,
router/service split, educational / no-PHI). Only module-specific deltas below.

This module **authors** CDS services. The sister module `api/cds_hooks/`
**executes** them. The CQL bridge spans both — `cds_hooks/CLAUDE.md` owns the
runtime/dispatch and ELM-cache narrative; this doc owns the authoring side.
Cross-link, don't restate.

---

## Three routers — and their resolved paths

All three self-prefix the full path and register in `api/routers/__init__.py`
group 5 ("Integration Services") with **no** extra registration prefix. The
resolved base equals the `APIRouter(prefix=...)` literal — but always confirm
against `routers/__init__.py` per the backend routing rule.

| File | Router prefix = resolved base | Purpose |
|---|---|---|
| `router.py` | `/api/cds-studio` | Service registry, metrics, versioning, rollback (HAPI-`PlanDefinition`-backed) |
| `visual_builder_router.py` (stubs over `visual_builder_service.py`) | `/api/cds-visual-builder` | Visual-service CRUD, test, **deploy**, CQL validate |
| `value_set_composer.py` | `/api/cds-studio/value-sets` | Student ValueSet CRUD + `$expand` proxy |

Note the trap: `router.py` and `value_set_composer.py` share the `/api/cds-studio`
stem but are **different routers**; `visual_builder_router.py` lives under a
**different** stem (`/api/cds-visual-builder`). The frontend builder UI talks to
`/api/cds-visual-builder`; the registry/dashboard talks to `/api/cds-studio`.

---

## What a saved service actually is

A visual service is one DB row in `cds_visual_builder.service_configs`
(`VisualServiceConfig`, `visual_service_config.py`). The `service_type` column
(`VARCHAR`, not an enum despite `ServiceType` existing) forks three authoring
paths. Two predicates in `visual_service_config.py` decide everything:
`runs_on_cql()` (executes through the bridge: `cql-based`, `rule-based`) and
`is_cql_service_type()` (authored as CQL text: `cql-based` only).

| Path | `service_type` | Logic stored in | Materializes to HAPI |
|---|---|---|---|
| **Visual condition tree** | anything except `cql-based` / `rule-based` | `conditions` JSON column | nothing at save — interpreted live by `VisualServiceProvider` |
| **Rule document** (Rule Builder) | `rule-based` | `conditions` holds a `rule_version: 2` document (`rule_model.py`); `cql_source` is *derived* by `rule_compiler.py` on every create/update (`compile_rule_document`) | same as CQL below |
| **CQL** | `cql-based` | `cql_source` TEXT column | `Library` + `PlanDefinition` on save (see below) |

Rule documents: design and the compiler's rules in `docs/design/CDS_RULE_ENGINE.md`;
legacy trees convert with `rule_legacy.from_condition_tree` (the Show CQL panel
and `POST /api/cds-visual-builder/rules/compile`). The card lives in
`card_config` and is mirrored into the document at compile time, so a card
edit recompiles. Golden CQL for the seeds: `tests/api/cds_studio/golden/`.

For the visual path nothing is generated: `VisualServiceProvider`
(`visual_service_provider.py`) interprets the `conditions` JSON tree directly
against HAPI on every hook call. (A Python "reference implementation" used to
be generated into a `generated_code` column; it was never executed and was
removed with the Code Builder, which stored Python nothing could import.)

Deploy of a visual service PUTs a discovery-only `PlanDefinition/vb-{service_id}`
(`build_visual_plan_definition()`); the registry and the CDS Hooks discovery
document are built from HAPI PlanDefinitions, so a row without one is invisible.
`seed_reconcile.py` (started from `main.py`) runs three stages at start-up:
1. `migrate_legacy_condition_trees`: every `condition-based` row whose tree
   `rule_legacy.from_condition_tree` can express becomes `rule-based`
   (document in `conditions`, CQL in `cql_source`); the rest stay on the
   Python evaluator and are logged with the reason.
2. `materialize_rule_services`: every ACTIVE `rule-based` row with no Library
   (seeded or just migrated) gets its stable Library + PlanDefinition and its
   old `vb-*` PlanDefinition deleted. The seeds in
   `postgres-init/07_cds_visual_builder_seed.sql` are rule documents generated
   from the wizard's starter templates
   (`frontend/src/modules/cds-studio/components/builder/starterTemplates.js`;
   `tests/api/cds_studio/test_seed_sql_shape.py` pins the two together).
3. the `vb-*` PlanDefinition for whatever still runs on the Python evaluator.

### Test step, explanation, cohort, deploy smoke test (rule engine phase 3)

| Call | What it does |
|---|---|
| `POST /services/{id}/test` | `$apply` for the cards, then `Library/$evaluate` for every define → `explanation` (`sets` with the records found, `named`, `checks` = the root blocks the compiler names `Check 1..n`, `applicability`, `card`); a cql-based service gets flat `defines`. An engine exception that `$apply` hid as "no cards" is an `[evaluation error]` entry in `errors`. |
| `POST /services/{id}/cohort` `{limit}` | `$evaluate Applicability` for the first N patients, sequentially (a burst drove HAPI into its heap limit on dev); who fires, per-patient ms and errors. |
| deploy | `_refuse_deploy_if_rule_cannot_evaluate`: `$evaluate` on the draft Library for one sample patient; an `evaluation error` is a 422 and nothing changes. |

---

## The CQL materialization pipeline (this module's core value)

`cql_artifact_builder.materialize_cql_service()` is the heart of the module.
It runs on every CQL-service create/update, and again on deploy. Steps:

1. **`inline_value_set_retrieves()`** — rewrites every `[Resource: "VS"]`
   retrieve into an inline `where exists (... C.code in {...})` clause. HAPI's
   `code:in=<canonical>` resolution needs Hibernate Search/Lucene, which the
   educational deployment does **not** run (UMLS reindex is too memory-hungry).
   The rewrite resolves the ValueSet's codes via plain `ValueSet?url=` +
   `compose.include[].concept[]` (no `$expand`) and bakes them into the CQL.
   Idempotent; unresolved ValueSets are skipped with a warning, not fatal.
   `_RETRIEVE_CODE_FIELD` maps each FHIR resource type to its codeable field —
   extend it when students start using a new resource type.
2. **Require `define Applicability:`** — `detect_cql_defines()` must find it or
   `ValueError`. It becomes `action.condition` (kind=applicability).
3. **Upload the `Library`** — draft uses `cql_dev_helper.upload_dev_library()`
   (content-hashed `Draft*` id, see `cds_hooks/CLAUDE.md` for the ELM-cache
   *why*); deploy uses `upload_stable_library()` (version baked into the name,
   `DiabetesCare` + `V` + `100` → `DiabetesCareV100`).
4. **`build_plan_definition()`** — wraps the Library: `named-event` trigger from
   `hook_type`, `action.condition` from `Applicability`, `action.dynamicValue`
   entries binding optional `CardSummary`/`CardDetail` defines to
   `action.title`/`description`, `action.priority` from card indicator
   (`INDICATOR_TO_PRIORITY`: info→routine, warning→urgent, critical→stat).
5. **PUT `PlanDefinition/{service_id}`** to HAPI, then `flush_cr_caches()`.

The PlanDefinition carries `service-origin="visual-builder"` plus
`hook-type` / `hook-service-id` extensions — that is the contract by which
`cds_hooks` dispatch finds and routes the service (see the dispatch table in
`cds_hooks/CLAUDE.md`).

### CQL define convention (students follow this)

| CQL `define` | Required | Wired into |
|---|---|---|
| `Applicability` | **yes** — boolean | `action.condition` — gates the card |
| `CardSummary` | optional — string | `dynamicValue` path=title |
| `CardDetail` | optional — string | `dynamicValue` path=description |

`APPLICABILITY_DEFINE` / `CARD_SUMMARY_DEFINE` / `CARD_DETAIL_DEFINE` constants
in `cql_artifact_builder.py` are the source of truth — `cds_hooks/cql_bridge.py`
keeps an independent copy of this same convention.

---

## ValueSet composer

Students build small ValueSets from catalog codes. `value_set_composer.py`
PUTs a FHIR `ValueSet` to HAPI (codes grouped by system under
`compose.include[]`) **and** mirrors metadata into
`cds_visual_builder.value_sets` (`VisualValueSet`) for fast list/search.

- `vs_id` is kebab-cased from the name; `wintehr-*` ids are **reserved** for the
  system terminology loaded by `scripts/load_terminology.py` and rejected.
- `ValueSet.name` allows spaces (it is FHIR datatype `string`, not `id`) —
  deliberately, so CQL `[Condition: "Diabetes Mellitus"]` retrieves match. The
  name is whitespace-normalized on save to kill invisible trailing-space bugs.
- Every write calls `flush_cr_caches()` (`hapi_admin.py`) — editing codes
  in-place doesn't change the canonical URL, so HAPI's CR expansion cache would
  otherwise serve stale codes. See the cache narrative in `cds_hooks/CLAUDE.md`.
- `visual_builder_service._validate_cql_valueset_urls()` rejects CQL on save
  whose `valueset` declarations point at canonical URLs with no matching
  composed ValueSet — fails loud instead of a silent runtime `{"cards": []}`.

---

## Draft vs. deploy

`POST /api/cds-visual-builder/services` (create) and `PUT .../services/{id}`
(update) materialize CQL in **draft mode** (`stable=False`) — content-hashed
Library, fast iteration. `POST .../services/{id}/deploy` re-materializes in
**stable mode** (`stable=True`) at a version-tagged canonical URL, version
`1.0.{service.version}` from the config column that the `increment_version`
trigger (`postgres-init/06`) bumps whenever logic, card, prefetch or CQL change.
The same trigger writes the replaced state to `service_versions`, which is
what the registry's Versions tab and `POST /api/cds-studio/services/{id}/rollback`
read; rollback restores a snapshot (CQL included) and re-materializes a
deployed CQL service.

Scratch Libraries are cleaned up as they are superseded: update and deploy
delete the previous `Draft*` Library (`_delete_draft_library`), the Studio's
hard delete removes the PlanDefinition and every Library it referenced, and
`cql_bridge._validate_library` deletes its `ValidateProbe*` upload after the
compile. Anything a crash leaves behind is reclaimed by the Command Center job
`cql_expunge_drafts` (`scripts/active/expunge_dev_libraries.py`).

CQL create/update is **transactional against HAPI**: if `materialize_cql_service`
throws, the `VisualServiceConfig` row is deleted/rolled back so no CQL row is
left without its HAPI artifacts.

---

## Start here

- `cql_artifact_builder.py` — `materialize_cql_service()` + `build_plan_definition()`.
  The whole CQL authoring pipeline. Read its module docstring first.
- `visual_service_config.py` — `VisualServiceConfig` / `VisualValueSet` ORM
  models + `is_cql_service_type()`. The DB schema mapping notes are load-bearing.
- `visual_builder_service.py` — `create` / `update` / `deploy` show the
  fork-by-`service_type` save flow end-to-end.
- `visual_service_provider.py` — `VisualServiceProvider.execute()` — how a
  condition-tree (non-CQL) service runs.
- `cds_hooks/CLAUDE.md` — the runtime/dispatch side and CQL-bridge cache *why*.

---

## Out of scope / what NOT to do here

- **CQL execution, `$apply`, the RequestGroup→Card translator, the ELM-cache
  rationale** → `api/cds_hooks/` (`cql_bridge.py`, `cql_dev_helper.py`). This
  module generates artifacts; it does not run them.
- **No `cds` schema, no custom FHIR tables.** `Library`/`PlanDefinition`/
  `ValueSet` live in HAPI `hfj_*`; builder configs live in the
  `cds_visual_builder` schema (`postgres-init/06_cds_visual_builder.sql`) — note
  that is a distinct schema from `cds_hooks`.
- Built-in services are registry classes in `cds_hooks/services/builtin/`;
  the Studio lists them (`service-origin=built-in`) but cannot create them.
  `POST /api/cds-studio/services/built-in` and the Monaco "Code Builder" that
  called it were removed in Dec 2026: they stored Python under a module path
  (`api.cds_studio.custom_services.*`) that never existed, so the services
  showed in the registry and returned no cards.
- Student-facing CQL authoring guidance → `docs/STUDENT_CQL_PRIMER.md`,
  `docs/CQL_AUTHORING_PROMPT.md`, `docs/CDS_STUDIO_*.md`.

---

## Debugging — symptom → where to look

| Symptom | Look at |
|---|---|
| Save 400 "missing `define Applicability:`" | CQL has no Applicability gate — `detect_cql_defines` in `cql_artifact_builder.py` |
| Save 400 "references ValueSet canonical URL(s) that don't match" | `_validate_cql_valueset_urls` — canonical URL is kebab-case from the VS name; compose the VS first |
| Save 502 "Failed to upload CQL artifacts" | `materialize_cql_service` threw — HAPI down or rejected the Library/PlanDefinition; DB row was rolled back |
| CQL edit not taking effect | Draft Library is content-hashed; check the `Draft*` id changed. Deeper ELM-cache notes in `cds_hooks/CLAUDE.md` |
| ValueSet code change not reflected at runtime | CR expansion cache — confirm `flush_cr_caches()` fired (`HAPI_ADMIN_TOKEN` set, overlay deployed) |
| `[Resource: "VS"]` retrieve returns empty at runtime | `inline_value_set_retrieves` skipped it — resource type missing from `_RETRIEVE_CODE_FIELD`, or VS had no explicit codes |
| Test panel: "$apply returned no cards" | `Applicability` evaluated false for that patient — not an error. An `[evaluation error]` entry is the engine throwing; `$apply` hides it, `CQLBridge.evaluate()` reports it |
| CQL service deployed but not firing | PlanDefinition missing `service-origin`/`hook-type` extensions, or wrong dispatch fork — see `cds_hooks/CLAUDE.md` |
| Frontend builder call 404s | `/api/cds-visual-builder` vs `/api/cds-studio` stem confusion — see router table above |
