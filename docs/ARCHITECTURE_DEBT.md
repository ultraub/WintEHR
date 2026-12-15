# Architecture Debt & Opportunity Map

**Last Updated**: July 2026

A measured survey of cleaning / harmonizing / modularity opportunities across
WintEHR, produced by four parallel static-analysis sweeps (frontend data-access
census, frontend reachability census, backend structure survey, extensibility
audit) plus first-hand findings from the MIMIC-on-FHIR import work. Numbers
below are measured — import-graph analysis, route resolution, literal counts —
not impressions. This document tracks the findings and the agreed remediation
order; strike items through (with the PR number) as they land.

---

## Motivating case study

Rendering a medication's *name* required fixes in **six** places (PRs #275,
#277, #279, #281, #282, #283) because six code paths privately re-implemented
"resolve what to call this medication": the patient preview page, Chart Review,
the FHIRResourceContext fetch stamps, Pharmacy's lookup path, mixture
(ingredient-traversal) handling, and the Orders tab's private search service.
That is the signature of the debt catalogued here: the platform repeatedly
solves one concept in N private copies, and the copies drift.

---

## Findings (measured)

### F1 — ~43% of the frontend is unreachable dead code

283 of 662 non-test source files (~98,000 LOC) are unreachable from
`src/index.js`. Verified two ways: static import graph (including literal lazy
`import()` chunks) plus a path-based reference scan of all live code. It
clusters into whole abandoned subsystems rather than scattering:

- `components/clinical/results/` — 11/11 files dead (5,041 LOC)
- `components/clinical/dialogs/` — 13 files, an entire second dialog framework
- `components/clinical/workspace/cds/` — 12 files, a complete CDS card-builder UI
- `components/fhir-explorer-v4/query-building/components/` — 6/6 dead
- `services/` — 27 of 54 files dead (~14,300 LOC), incl. two circular-barrel
  "unified facades" (`services/cds/`, `services/medication/`) nothing imports
- Two failed consolidation layers: `HttpClientFactory.js` (569 LOC, 0 importers)
  and the `utils/{date,status,fhir,collection,string}` TS layer (2 live consumers)
- `hooks/` — 33 backwards-compat re-export shims, 17 with zero importers
- Backend: ~3,680 dead lines incl. `api/services/data/` and
  `api/services/analytics/` (whole subpackages), verified by repo-wide grep

Tooling: `frontend/scripts/find-dead-code.mjs` (reachability + orphan-test +
grep safety nets). Re-run it before and after any deletion PR.

### F2 — No single data-access path (the medication saga, generalized)

- ~30 distinct fetch entry points; 118 files import `fhirClient` directly
  (301 call sites); 60 of them are components.
- **Four parallel HTTP transports** reach the same FHIR server: `fhirClient`
  (axios + cache + queue), raw `fetch` (`enhancedOrderSearch`,
  `enhancedImagingSearch`, `providerResolverService`), raw axios + `buildUrl`
  (`cdsClinicalDataService` — 31 importers, the most-imported data service),
  and `services/api.js`.
- **46 independent `Map` caches across 30 files, 25 uncoordinated TTLs.** The
  same Observation can be "fresh" for 5, 10, or 30 minutes depending on which
  layer answers. `fhirClient.ts` and `clientConfig.ts` declare contradictory
  TTL/maxSize for the same client.
- 9 of 11 clinical tabs mix ≥2 data paths; 6 bypass the context entirely.
- Bundle `entry→resource` normalization is re-implemented in 29 files;
  `_include` handling in 29; patient-reference parsing in 31.

### F3 — Resource-type knowledge has no home

- 163 hardcoded resource-type array literals (75 frontend / 88 backend).
- 14 parallel frontend metadata catalogs (icons, colors, labels, groups) with
  memberships from 6 to ~140 types; 4 independent timeline implementations
  each with per-type switches.
- 7 conflicting copies of "which resources to load for a patient, at what
  priority" — measurably drifted (e.g. `AllergyIntolerance` is critical in one
  copy, important in another).
- Backend: two `REFERENCE_FIELDS` maps (25 vs 13 resource types) — the
  relationships API advertises links the traversal engine cannot follow.
- Sort-param knowledge (`authoredon` vs `authored` etc.) inlined as string
  literals at ~15 sites; the only structured mapping has 2 entries.

### F4 — Backend structure violates its own stated rules

- 13 files >800 lines under `api/` (15,745 lines = 26% of `api/`); the four
  god routers (cds_hooks 1,770 · orders 1,567 · visual_builder 1,539 ·
  pharmacy 1,526) hold business logic inline — 331-line handlers exist.
- 14 of 23 router directories have **no `service.py`**; `HAPIFHIRClient()` is
  constructed 137 times, never injected; 17 files bypass it with raw httpx.
- Route registration: 6 distinct prefix conventions across 37 registrations,
  leaking into **three proxy configs that disagree** (`vite.config.js`,
  `nginx-default.conf`, `nginx-ssl.conf`).
- `api/routers/__init__.py` try/except groups are all-or-nothing: one bad
  import in any of 12 clinical routers silently 404s all 12 (22 of 37 routers
  sit in two such blocks). The `FAILED_ROUTER_GROUPS` mitigation is dead —
  its only reader (`api/system/health.py`) is never registered.
- Duplicated service domains: catalog extraction ×3 (one with a live
  `TypeError` — see bugs), CDS service CRUD ×5, audit ×2, notification ×3,
  terminology ×3, WebSocket connection manager ×2.

### F5 — Where registries exist, they work

The tab registry (`clinicalTabRegistry.js`) genuinely drives 5 consumers;
adding a built-in CDS service is 3 edits in one file with fully derived
discovery. The codebase knows the pattern — it just wasn't applied to
resource types, routes, or data access. Extension cost today: new workspace
tab = 4 files (registry + 3 stale keyboard lists); new FHIR resource type =
25–30+ files; new CDS *hook type* = 11 lists; new data importer = from
scratch (the two existing importers share zero code).

---

## Live bugs found by the surveys

| # | Bug | Where |
|---|-----|-------|
| B1 | ~~`DynamicCatalogService(db)` called with a session its `__init__` doesn't accept → `TypeError` at request time on `/api/clinical/lab-catalog` and `/api/clinical/condition-catalog`~~ **Fixed** — argless construction, unused db dependency dropped, 3 regression tests | `api/clinical/cds_clinical_data.py`, `tests/api/clinical/test_cds_clinical_data_catalogs.py` |
| B2 | ~~Keyboard tab lists have 10 entries vs registry's 12~~ **Fixed** — shortcuts and cycle order derive from `clinicalTabRegistry`; ctrl+Tab cycles all 12 tabs, digit keys map to strip position, help dialog derives too; 3 tests | `hooks/ui/useKeyboardNavigation.js`, `registryCoverage.test.js` |
| B3 | ~~`GET /api/health` in `main.py` is shadowed by the CDS Hooks router's `/health`~~ **Fixed** — CDS diagnostics moved to `/api/cds-hooks/health`; `/api/health` is main.py's and reports `FAILED_ROUTERS` | `main.py`, `cds_hooks_router.py`, `tests/api/test_router_registration.py` |
| B4 | ~~5 of 11 backend CDS hook types are invisible/uncreatable in every frontend surface~~ **Fixed** — one frontend source (`constants/cdsHookTypes.js`, all 11) drives the context enum, both service dialogs, both pickers, and the wizard (which offered 3); twin parity tests pin frontend↔backend lockstep | `constants/cdsHookTypes.js`, `tests/api/cds_hooks/test_hook_type_parity.py` |
| B5 | ~~`REFERENCE_FIELDS` drift: 12 resource types advertised by `/fhir-relationships/schema` are untraversable by the relationship cache~~ **Fixed** — both derive from `api/fhir/reference_fields.py` (25 types / 152 fields); traversal follows everything the schema advertises; 4 parity tests | `api/fhir/reference_fields.py` |
| B6 | ~~`nginx-default.conf` proxies `/ws` → backend `/ws`, but the WS router resolves to `/api/ws`~~ **Fixed** in the proxy reconciliation — all four configs now agree; dead `/ws` and `/dicom` special-cases removed | `nginx-default.conf`, `nginx-ssl.conf`, `vite.config.js`, `deploy/nginx-prod.conf.template` |
| B7 | ~~`notifications_helper.py` documented as live in two CLAUDE.md files; it has zero importers~~ **Fixed in the purge** — file deleted, both CLAUDE.md files corrected | `api/CLAUDE.md`, `api/clinical/CLAUDE.md` |

---

## Ranked opportunity map

| # | Opportunity | Status |
|---|-------------|--------|
| **1** | **Dead-code purge.** Delete the 283 unreachable frontend files (~98k LOC) and ~10 dead backend modules, each triple-verified (import graph + path-reference grep + build/tests/lint). | **DONE** — frontend: 276 files deleted at `609841e6` (resurrect from parent `f4afc884`); backend: 10 modules + 2 empty subpackages in the follow-up commit. 9 files preserved deliberately (see below). |
| **2** | **One frontend data-access path.** Migrate callers to the existing context/fhirClient stack — not a new layer (two previous new-layer attempts died unadopted). | **in progress** — transports consolidated to exactly two (`fhirClient` for FHIR, `api.js` for backend): `cdsClinicalDataService` off its private axios, `enhancedOrderSearch` off raw fetch (FHIR search now rides fhirClient's cache/dedup/retry; its private search cache dropped); the purge already removed the other two raw-fetch services and the contradictory `clientConfig.ts`. Bundle normalization unified: `core/fhir/utils/bundleUtils.extractBundleResources` (handles SearchResult/Bundle/wrapped/null + the #281-class resourceType filter) replaced 41 hand-rolled `entry→resource` mappings across 17 files, incl. the context's own standardizeResponse; FHIR *List* resource `.entry` sites were adjudicated as NOT bundles and deliberately left. Cache collapse done as a RULE plus targeted fixes (recorded in `src/services/CLAUDE.md` §Caching rules): raw FHIR responses are fhirClient's to cache, and both module-level forever-caches of FHIR data were removed — `useMedicationResolver`'s never-evicted medication Map (stale meds + stuck failure-nulls) and `DiagnosisPicker`'s per-patient condition Map (new problems invisible until page reload); api.js-transport caches and component-lifetime/derived-value memoization stay by design. Tab migration: Results (3 searches) and Summary (3 searches) now flow through `searchResources` — shared store, dedup, one cache; ImagingTab is a DOCUMENTED exception (its `_include`'d Endpoints would be dropped by the #281 type filter — migrate when `searchResources` returns `{resources, included}` separately). Context callback identities STABILIZED: the six leaf offenders (`getCachedData`, `cleanupOldResources`, `setResources`, `addResource`, `clearCache`, `fetchPatientBundle`) now use `useStableCallback`, cascading stable identities to every action built on them; render-time READERS deliberately keep reactive identities (policy comment at the site). The Results/Summary dep-array exclusions are removed — honest deps are loop-safe now. Include-support closed and ImagingTab migrated — no tab issues raw FHIR searches anymore. Pharmacy side-services ADJUDICATED done-by-substrate: all four already ride fhirClient, and their Maps are workflow state (subscriptions, List working sets), not response caches — legitimate feature-layer services under the codified rules. **#2 COMPLETE**: two transports, one bundle normalization, one caching policy, stable context identities, every tab through the context. Revisit pharmacy only if behavior bugs surface. |
| **3** | **Resource-type registry.** One frontend module (icon, color, label, priority tier, sort params, export columns per type) and one backend `REFERENCE_FIELDS` source of truth; point the 14 catalogs and 7 priority lists at it. Drops "add a resource type" from 25–30 touch points to a handful. | **in progress** — `core/fhir/resourceRegistry.js` owns tiers/membership/labels/HAPI-sort-names; all surviving priority lists + sort maps migrated (2dd9f23a); hook-type lists unified (B4). B5 done (`api/fhir/reference_fields.py`). Display metadata: **boundary decision** — the registry owns semantics; themes/features own presentation (colors stay in `categoricalAccents`, icons in their features), with `registryCoverage.test.js` as the drift alarm binding them to registry membership. Explorer/Timeline per-type configs stay feature-local by the same rule. |
| **4** | **Backend registration/routing hardening.** Per-router try/except; health endpoint reporting failures; one prefix convention; reconcile the three proxy configs. | **DONE** — flat per-router `ROUTERS` list (one failure = one router down, not twelve), `/api/health` reports `FAILED_ROUTERS` (B3 fixed), dead `api/system/health.py` removed; prefix convention normalized to full-prefix-in-file (OpenAPI-diff-proven neutral), escapees folded in (`/api/dicom` — fixing DICOM viewer calls that were broken per-environment — and `/api/clinical/notes`, zero live callers); proxy configs reconciled: `/dicom` and bare-`/ws` special-cases removed everywhere, `/api/ws` fixed in nginx-default (B6). Deliberate non-`/api` survivors: `/fhir`, SMART spec paths. |
| **5** | **Service extraction for the four god routers** (pharmacy, orders, cds_hooks, visual_builder — ~6,400 lines of inline logic). After #4, one router at a time, adding tests per extracted service. | **in progress** — **pharmacy DONE**: 1,526-line router split into `models.py` (8 models) + `service.py` (~1,300 lines, ONE injected HAPI client replacing 12 per-handler constructions) + thin `pharmacy_router.py` stubs; the dispense/MAR signing gates moved with the logic, their tests rewritten to inject a mock client (no dotted-path patches), and both gates mutation-proven (sabotage→red, restore→green); extraction surfaced B12. **orders DONE**: 1,567-line router split the same way (14 models, 11 methods, 10 client constructions collapsed to one); the router had ZERO prior test coverage — the extraction added the first tests for the CPOE allergy-blocking gate (high alert blocks unless overridden; override stamped as extensions) and the discontinue status gate (active/draft only; MedicationRequest→stopped+statusReason, ServiceRequest→revoked+note), both mutation-proven. **cds_hooks DONE**: 1,777-line router split into `api/cds_hooks/service.py` (CDSHooksService: discovery/execution/feedback/CRUD, request-scoped db + injected HAPI client resolved late so source-module test patches still bind) + 310-line stub router; the four `*_alias` routes now delegate to the same service method (orders' NameError class eliminated by construction); two hidden dependents repointed (`actions/router.py` imported get_persistence_manager THROUGH the router; `cds_studio/service.py` called the execute_service handler). **visual_builder DONE**: 1,539-line router split into `visual_builder_service.py` + stub router; first tests added for `_validate_cql_valueset_urls` (save-time rejection of unresolvable ValueSet URLs) and `_data_requirements_to_prefetch`. **#5 COMPLETE** — all four god routers are models/service/thin-stubs with injected clients. Documented compromise in all services: methods raise `HTTPException` directly (bodies moved verbatim for behavior fidelity); a domain-exception pass is possible follow-up. |
| **6** | **Importer toolkit.** Extract the shared concerns both existing importers solved independently into `backend/scripts/lib/`. | **deferred** (2026-07-26, per Rob — not needed at this time; revisit when the next dataset import comes up) |
| B8 | ~~CPOE sign doesn't attach the authenticated practitioner~~ **Corrected + fixed** — the reference WAS set (my first check read `.display`, not `.reference`); the real gap was a missing `display`, so every order list rendered no ordering provider. Sign now writes reference + display | `OrderComposer.jsx` |
| B9 | ~~Condition dialogs label SNOMED codes as "ICD-10"~~ **Fixed — was worse than a label bug**: the dialog hardcoded the ICD-10-CM system URI on save, so SNOMED problem-list codes were PERSISTED as ICD-10 (wrong data in a FHIR-teaching platform). Codes now carry their real system end to end via `getCatalogCoding`/`getCodeSystemLabel`; labels derive from it | `ConditionDialogEnhanced.js`, `fhirFieldUtils.js` |

| B10 | ~~Catalog API asserted facts it had no data for: every medication `is_formulary: true` / `is_controlled_substance: false` / `requires_authorization: false`, every lab test `specimen_type: "blood"`~~ **Fixed** — unknown is now `None`; the booleans had zero consumers but would have taught students that (e.g.) a controlled substance is uncontrolled, and that a urinalysis is a blood specimen | `api/catalogs/models.py`, `dynamic_catalog_service.py` |
| B11 | ~~Medication catalog read five keys the extractor never emits (`brand_name`, `strength`, `form`, `route`, `dosages`) — always null, so strength display and drug-class categorization silently never worked~~ **Fixed** — phantom reads removed and documented; RxNorm display already carries strength/form inline | `api/catalogs/service.py` |

| B12 | ~~`GET /api/clinical/pharmacy/queue` 500'd for every caller since it was written: it sorted MedicationRequest by `-authored` (ServiceRequest's parameter name), so HAPI returned 400~~ **Fixed** — `-authoredon`, with a test asserting the outgoing search. Invisible to the suite (nothing asserted the search params) and to the UI (the Pharmacy tab reads through the FHIR context, not this endpoint); surfaced only by curling the endpoint on the deployed box after the service extraction | `api/clinical/pharmacy/service.py` |
| B13 | ~~`GET /api/clinical/orders/` (and `/active`) 500'd since inception — B12's twin: one shared `_sort=-authored` sent to both resource types; ServiceRequest accepts it, MedicationRequest's parameter is `authoredon`, HAPI 400s, endpoint 500s~~ **Fixed** — per-type sort inside the query loop, with a test asserting both outgoing sorts. Same discovery path as B12: green suite, dead endpoint, caught only by curling the deployed box | `api/clinical/orders/service.py` |
| B15 | ~~MAR: recording a dose didn't flip its grid cell when charted >60 min from the scheduled slot — the record endpoint stamped the cell's scheduled time on a `scheduled-dose-time` extension, but the matcher never read it and matched only on effective-time proximity; the orphaned admin fell into `unscheduled_admins`, which the UI doesn't render, so the nurse's action looked like a no-op~~ **Fixed** — two-pass match: the stamp is the authoritative link (exact, steal-proof), proximity remains the fallback for admins recorded outside the MAR. Found live on wintehrdev (two orphaned demo-nurse admins, retroactively matched by the fix) | `api/clinical/administration/service.py` |
| B16 | ~~MAR left rail garbled: fixed-height row let long `dose_text` wrap with no overflow clip — med name pushed out of view under the sticky header, dose fragments bled across rows~~ **Fixed** — rail clips, dose text single-line ellipsized with tooltip, indication chip width-capped | `AdministrationRecord/MedRowHeader.jsx` |
| B17 | ~~DICOM viewer dead on any stock dcm4chee deployment: the compose-default `DICOM_QIDO_URL` lacked a trailing slash, so `urljoin(base, "studies")` REPLACED the `/rs` segment (404 → 503 → viewer silently blank); the default `DICOM_WADO_URL` pointed at the legacy WADO-URI endpoint though the service builds WADO-RS paths~~ **Fixed** — service normalizes both URLs into urljoin-safe bases; compose defaults point both at the RS root; regression tests pin it. wintehrdev never hit it (its .env spelled the URL with a slash); found restoring imaging on eastus2. Companion UX wart also fixed: the viewer's loading/error branches rendered bare in-flow elements (only the success branch had the fixed overlay), so a metadata failure painted its Alert off-viewport — now all three states share the overlay, the error names the server's detail, and Try again / Close are offered; pinned by DICOMViewer.error.test.jsx | `api/dicom/service.py`, `docker-compose.yml`, `imaging/DICOMViewer.js` |
| B14 | **FIXED (PR #353)** — sessions are Redis keys shared by every worker (`api/auth/session_store.py`). Was: training-mode sessions lived in an in-process class dict (`AuthService.training_sessions`) but prod runs uvicorn `--workers 4` — a login lands on one worker, so any Bearer-authenticated call 401s ~75% of the time. The UI never notices only because its clinical reads/writes ride the `/fhir` proxy and most backend endpoints skip auth; any direct API consumer (curl, scripts, external SMART apps using session tokens) hits the roulette. Fix direction: store training sessions in Redis (`REDIS_URL` already provisioned and documented as "session caching" — the code never used it for that) | `api/auth/service.py` |
| B18 | ~~Every seeded CDS Studio example was dead: `postgres-init/07` inserted six services as ACTIVE with no `vb-*` PlanDefinition (the registry and discovery are built from HAPI) and in a `{"field": ...}` condition shape no evaluator reads~~ **Fixed** — seed rewritten in the provider's shape (five services, mirrored by the wizard's starter templates; `test_seed_sql_shape.py` pins the pair) and `api/cds_studio/seed_reconcile.py` creates the missing PlanDefinition at start-up. Found by the Dec 2026 CDS Studio deep dive: suite green, dev discovery listed only the ten built-ins | `postgres-init/07_cds_visual_builder_seed.sql`, `api/cds_studio/seed_reconcile.py`, `starterTemplates.js` |
| B19 | ~~Two of the Studio's four "New Service" builders could not produce a running service: the Code Builder stored Python under a module path that never existed (`api.cds_studio.custom_services.*`, so `LocalServiceProvider` returned no cards) and the Template Builder's save called an `onSave` prop the page never passed~~ **Fixed** — both removed with the 759-line Python code generator they fed; the five templates became starter presets inside the Visual Builder wizard | `cds_studio/router.py`, `CDSStudioPage.jsx`, `VisualBuilderWizard.jsx` |
| B20 | ~~`GET /api/clinical/pharmacy/mar/{patient}` was a 500 for any patient with a MedicationAdministration that has no `request` reference (Synthea writes many: vaccines given in a visit, inpatient doses) — `MAREntry.medication_request_id` was a required `str`~~ **Fixed** — optional. Found in the prod backend log (Dec 2026); the suite never fed the model a None | `api/clinical/pharmacy/models.py` |
| B20 | ~~Studio registry showed "Success Rate 1.0%" for a perfect service (backend returned a 0–1 fraction, every screen appends `%`), "1.0.0" for every CQL service however often it was redeployed (the CQL PlanDefinition never carried the `version` extension the list reads), and "Unknown service origin / Unknown" in the Configuration breakdown for anything authored in the Studio~~ **Fixed** — rates are percentages at the source, `build_plan_definition` sets the version, breakdown knows `visual-builder` and tells the CQL provider from the condition-tree one by the Library reference | `cds_studio/service.py`, `cql_artifact_builder.py` |
| B21 | ~~Every `[Type: "VS"]` retrieve in a Studio service was rewritten to `[Type] R where exists (R.code.coding C where ...)`: the engine fetched the patient's whole resource type and filtered in memory. On prod's Synthea records (3,900 Observations per patient) each retrieve took seconds (five student services at 12–16 s per hook), and the engine's paging stops at 2,500 resources, so the newest results were silently missing~~ **Fixed** — the rewrite now declares the codes as a `concept` and retrieves `[Type: "VS codes"]`, which compiles to a `code=` search HAPI filters; deployed Libraries with the old form are refreshed at start-up. Found in the prod backend log (`Very slow request`), measured on wintehrdev: 26 results in 0.7 s versus 12 of 26 in 2.2 s | `api/cds_studio/cql_artifact_builder.py`, `seed_reconcile.py` |
| B21 | ~~HAPI litter: each Validate click left a `ValidateProbe<hash>` Library, each CQL save a `Draft<Name><hash>`, and neither deploy nor delete removed them (dev held hundreds; `expunge_dev_libraries.py` existed but nothing ran it)~~ **Fixed** — validation deletes its probe, update/deploy delete the superseded draft, the Studio's hard delete removes the PlanDefinition's Libraries, and the Command Center job `cql_expunge_drafts` sweeps the rest | `cql_bridge.py`, `visual_builder_service.py`, `jobs_registry.py` |
| B22 | ~~Visual (condition-tree) rules missed data past HAPI's first page: `VisualServiceProvider` searched Condition/MedicationRequest/AllergyIntolerance with no `_count`, so a patient with more than 20 active problems could carry the exact code a rule asked for and never get the card~~ **Fixed** — set-valued searches ask for 500; `test_visual_service_provider.py` pins the outgoing request. Found live on wintehrdev: a Synthea adult with 27 active problems, "CKD stage 3" on page two, zero cards with a green suite | `api/cds_studio/visual_service_provider.py` |
| B23 | ~~`withinDays` / `olderThanDays` in the visual rule engine did `int()` on the value and `encounter.lastDate` hands over an ISO datetime, so "last visit older than N days" was always False (the `except` branch)~~ **Fixed** — both shapes go through `_days_ago`; test in `test_visual_service_provider.py`. Found live on wintehrdev: hypertension-followup evaluated a 1983 encounter as not older than 180 days | `api/cds_studio/visual_service_provider.py` |
| B24 | ~~The hook dispatcher found a visual-builder service's row by the integer primary key stored in the PlanDefinition's `visual-service-id` extension, so deleting and recreating the row (a reseed, an import) left every hook call 500 "Visual service not configured"~~ **Fixed** — lookup is by the row's `service_id` (the stable, unique key the hook URL carries); the integer is a fallback for older PlanDefinitions. Found live on wintehrdev after reseeding | `api/cds_hooks/service.py` |
| B25 | ~~Rollback 500'd on every service: the UPDATE bound the version row's `conditions`/`card_config` (Python list/dict) straight into jsonb columns, which asyncpg refuses (`'list' object has no attribute 'encode'`); the fake db in the suite accepted it~~ **Fixed** — values are `json.dumps`'d and cast; `test_rollback_binding.py` pins the bound types. Found live on wintehrdev | `api/cds_studio/service.py` |
| B26 | ~~Editing a deployed CQL service re-materialised a draft and left the stable `<Name>V<n>` Library orphaned in HAPI forever; hard delete also left `service_versions` / `execution_logs` rows (string key, no foreign key)~~ **Fixed** — update/deploy/delete remove whichever Library the row stopped pointing at; hard delete clears both tables. Found live: one Library and one version row after a create/deploy/edit/delete round trip | `api/cds_studio/visual_builder_service.py`, `api/cds_studio/service.py` |
| B27 | ~~"ValueSets used by this CQL" never appeared in the wizard's create mode (issue #124): the resolver listed the catalog with `limit=500`, the endpoint caps at 200 and answers 422, and the call ran on every keystroke in the CQL editor; the catch only logged~~ **Fixed** — `listAllValueSets` pages at the endpoint's cap, the resolve effect is debounced, the parse/match logic lives in `valueSetReferences.js` with tests. Found live on wintehrdev by composing a ValueSet in a new CQL service | `modules/cds-studio/components/builder/VisualBuilderWizard.jsx`, `services/cdsStudioApi.js` |
| B28 | ~~`LocalTerminologyIndex` held one `sqlite3` connection and drove it from the `asyncio.to_thread` workers that `search_multi` fans out to; two concurrent searches interleaved cursors, so catalog search returned another search's rows, a short list, or raised `not enough values to unpack` (371 of 800 concurrent calls in a stress run). Unit tests ran one search at a time; the suite only saw it as a once-in-a-while CI failure of `test_search_multi_runs_concurrently`~~ **Fixed** — one connection per thread, `close()` closes them all; stress test | `services/local_terminology_index.py`, `tests/services/test_local_terminology_index.py` |
| B29 | ~~FHIR Explorer: Query Studio paging rebuilt the search from HAPI's `next` link, whose last path segment is the server root (`/fhir/R4?_getpages=…`), so Next Page requested `GET /fhir/R4/R4` (404, "Unknown resource type 'R4'"); the result count showed the page size ("200 found" for 24,817 observations) because the search never asked for `_total`; the dashboard's sample queries and the catalog's Explore/Query buttons navigated to views that did not exist or dropped their payload; and the shell swapped the mounted view for a spinner whenever the shared context flagged any type as loading, so a view's state was lost mid-query~~ **Fixed** — paging goes through `fhirClient.fetchPage(url)`, Studio searches add `_total=accurate`, `handleModeChange` carries a payload the target view reads, and the shell's spinner shows for the first warm-up only. The component test mocked `fhirClient.search` and asserted on rendered rows, never on the request or the paging URL. Found live on wintehrdev by paging `Observation?category=vital-signs` | `components/fhir-explorer-v4/query-building/QueryStudioEnhanced.jsx`, `core/FHIRExplorerApp.jsx`, `core/fhir/services/fhirClient.ts` |


Live bugs B1–B7 are small; fold each into whichever slice touches its area,
or batch as a standalone fix PR.

---

## Preserved future development (deliberately NOT deleted)

Unreachable code that was adjudicated as *unfinished features worth
finishing* rather than abandoned. Kept in the tree and documented here so
the intent survives; wire these in rather than rebuilding:

| Feature | Files kept | Evidence of intent |
|---|---|---|
| **SMART app launcher UI** | `frontend/src/components/smart/` (`SMARTAppLauncher`, `AppCard`, `index`) | Backend SMART OAuth2/PKCE stack is live (`api/smart/`), `SMARTContext` is live, apps are seeded (`seed_smart_apps.py`). The launcher was wired into `ClinicalSidebar`, which was orphaned by a later layout change (Feb 2026). Finish = render `SMARTAppLauncher` from a live surface. |
| **Medication reconciliation** | `MedicationListManager.js`, `hooks/medication/useMedicationLists.js` (+ flat shim), `MedicationCRUDService.js`, `MedicationWorkflowService.js`, their tests | PR #264 explicitly adjudicated these canonical and repaired the analysis pipeline (`getMedicationReconciliation` → categorize → analyze) with regression tests. Finish = route `MedicationListManager` into a live surface (e.g. Pharmacy tab or a workspace dialog). |
| **CDS Hooks compliance test + model** | `services/__tests__/cdsHooksCompliance.test.js`, `models/cdsService.js` | The test validates the LIVE `cdsHooksService` against the CDS Hooks 2.0 spec; the model is its validation helper (and one of the 11 hook-type lists — F5/B4). |

Deleted-but-noteworthy (resurrect from git history at the pre-purge SHA if
the workflow gets built):

- **Result acknowledgment UI** — backend endpoints are live
  (`results_router.py` `/acknowledge`, Provenance-based) with zero frontend
  consumers; the old panel (`ResultAcknowledgmentPanel`,
  `resultsManagementService`) was a year stale and pattern-drifted.
- **CPOE order field components** (`components/clinical/orders/fields/`,
  Feb 2026) — a half-landed order-dialog revamp; live order dialogs exist.
- **Six standalone medication services** (search / discontinuation /
  effectiveness / reconciliation / status / validator) — no reachable
  consumers; the reconciliation concept lives on in
  `MedicationWorkflowService` (kept above).
- **Clinical scenario engine** (`api/services/data/scenario_engine.py`) —
  guided educational scenarios (diabetes management, hypertensive crisis,
  acute MI) is a genuinely good idea for this platform, but the deleted
  implementation was built on the pre-HAPI custom-table architecture
  (`from models.models import Patient…`) and cannot run against the current
  system. Rebuild on HAPI if the idea is picked up; don't resurrect.

Related hygiene noted during the purge, not yet fixed: UI Composer's backend
prompt templates (`claude_cli_service.py`, `claude_integration_service.py`,
`ui_composer_service.py`, `simplified_agents.py`) instruct generated code to
import the now-deleted `hooks/useFHIRResources` — harmless today because
generated code is display-only (`ComponentGenerator.createComponentFactory`
is a placeholder that never executes it), but the prompts should reference
the live data-access API when opportunity #2 lands. Several
`src/test/debug*.js` files are also *reachable from live code* and ship in
the bundle — untangle when their importers are next touched.

---

## Method / provenance

Produced 2026-07-26 by four parallel read-only survey agents over commit
`cec2d9d8`, cross-checked by an independent reachability analyzer
(`frontend/scripts/find-dead-code.mjs`). Dead-list validation: every file is
(a) unreachable in the static import graph from `src/index.js` (lazy chunk
imports followed), and (b) free of path-based references from live code —
each grep hit was individually adjudicated (all were substring collisions
with live files, e.g. `LabTrends` vs `LabTrendsChart`, or comments). Tests
that import dead modules are deleted with their modules.
