# FHIR Explorer v4 — module reference

Interactive FHIR R4 browser: browse the resource catalog, inspect schemas,
map relationships, and build and run queries. Reached at the `/fhir-explorer`
route (and `/fhir-explorer/query-studio-enhanced` standalone).

**Inherits** root + `frontend/CLAUDE.md` + `frontend/src/CLAUDE.md` patterns
(`fhirClient` is the FHIR client, contexts for shared state, relative imports,
handle loading/error/empty, env-agnostic URLs). Only module-specific deltas are
below.

---

## Start here

- `core/FHIRExplorerApp.jsx` — the app shell. Owns `currentMode` /
  `currentView` / `viewPayload` state, runs the one-time warm-up load, and
  routes each mode to a feature component. This is the entry the router
  renders.
- `core/UnifiedLayout.jsx` — navigation chrome (mode/view switcher).
- `core/DashboardHome.jsx` — landing view.
- `constants/appConstants.js` — `APP_MODES` and the per-mode view enums. This is
  the contract `FHIRExplorerApp` switches on.

---

## Mode / view structure

The app is organized as three modes, each with its own views — defined in
`constants/appConstants.js`, not derivable from anything else:

| `APP_MODES` | Views (`*_VIEWS`) | Feature components |
|---|---|---|
| `DASHBOARD` | — | `core/DashboardHome.jsx` |
| `DISCOVERY` | `CATALOG`, `SCHEMA`, `RELATIONSHIPS` | `discovery/ResourceCatalog`, `SchemaExplorer`, `RelationshipMapper` |
| `QUERY_BUILDING` | `STUDIO`, `WORKSPACE` | `query-building/QueryStudioEnhanced`, `workspace/QueryWorkspace` |

Adding a feature means: add the view to the right `*_VIEWS` enum, then wire it
into `FHIRExplorerApp`'s render switch. Nothing is auto-discovered.

A Natural Language view and a Visualization mode (charts, timeline, network
diagram) were removed in the 2025-12 cleanup: they ran on the 20-patient
warm-up sample while presenting it as the data set, and the network diagram
threw on any resource type outside its cluster table. Do not bring them back
on the same footing; a visualization needs its own query, not the sample.

### Navigation carries a payload

`handleModeChange(mode, view, payload)` stores `payload` as `viewPayload`,
which the shell passes to the view it renders: `{ resourceType }` to
`SchemaExplorer` (`initialResourceType`) and to `QueryStudioEnhanced`
(preselects the type), `{ query }` to `QueryStudioEnhanced` (`initialQuery`,
runs on arrival). The dashboard's sample queries, the catalog's Explore and
Query buttons and the workspace's Load all go through this. A view that
needs a handoff reads the payload; it does not reach into another view.

### The shell's spinner shows once

`FHIRExplorerApp` shows its loading screen until the first warm-up load has
finished (`warmedUp`), and never again. The shared `FHIRResourceContext`
flags a resource type as loading during any search, including the Studio's,
and gating the view on that flag swapped the mounted view for a spinner and
lost its state mid-query. Do not reintroduce a `fhirData.loading` gate
around `renderCurrentView()`.

---

## How queries execute

The Studio (`query-building/QueryStudioEnhanced.jsx`, the only query
interface; the earlier `QueryStudio` / `VisualQueryBuilder` /
`QueryPlayground` iterations are deleted) calls the `fhirClient` singleton
(`core/fhir/services/fhirClient`) directly:

- `executeQuery` splits the query string on `?` and `&`, keeps everything
  after the first `=` of each pair as the value, adds `_total=accurate`
  (HAPI omits `Bundle.total` otherwise and the client then reports the page
  size as the count), and records the run through the shell's
  `useQueryHistory` hook, which is what fills the dashboard's recent
  activity and the workspace's history.
- The results table opens on the columns a reader wants for the type
  (`utils/resultColumns.js`: an Observation on code, value, effective date,
  patient, status; a Patient on name, birth date, sex), never on id /
  resourceType / lastUpdated, which the query already says. Cell text goes
  through `utils/clinicalDisplay.js`; ids are one line in the monospace
  face. The count is stated once in the results header; the paging bar
  states the row range and page position, read off HAPI's self link.
- Paging follows the Bundle's `next` / `previous` links through
  `fhirClient.fetchPage(url)`. HAPI's links point at the server root
  (`/fhir/R4?_getpages=…`), so a resource type cannot be read off them;
  rebuilding the search from the URL produced `GET /fhir/R4/R4` (404).

Everything else reads the shared `FHIRResourceContext`: the shell's warm-up
load and the `fhirData` sample it builds for the dashboard and the catalog
(`hooks/useFHIRData.js` is a second facade over the same context, used by
the catalog and the relationship mapper). That sample is 20 patients plus
a few resources of the first; label it as a sample, never as the data set.
**No component here fetches FHIR with raw `fetch` against a hardcoded
`http://localhost:8888/fhir` URL.** Hardcoding the HAPI URL breaks every
non-localhost deployment; always go through `fhirClient` or the context.

---

## Directory structure (verified)

```
fhir-explorer-v4/
├── core/          FHIRExplorerApp · UnifiedLayout · DashboardHome
│                  __tests__/  FHIRExplorerApp · DashboardHome
├── discovery/     ResourceCatalog · ResourceDetailsPanel · SchemaExplorer
│                  RelationshipMapper · RelationshipFilterPanel
├── query-building/  QueryStudioEnhanced · __tests__/QueryStudioEnhanced.test.js
│                    utils/resultColumns.js  (per-type default columns, cell text, page position)
├── hooks/         useFHIRData · useQueryHistory
├── workspace/     QueryWorkspace.jsx
├── components/    ErrorBoundary.jsx   (the one boundary; wraps the mapper too)
└── constants/     appConstants.js · fhirResources.js
```

`constants/fhirResources.js` is the 45-type search-parameter table the Studio
uses (R4 names: `operational-status`, `signature-type`; Procedure has no
`outcome`). `ResourceCatalog.jsx` still carries its own 13-type table with
descriptions and difficulty for the catalog cards; the two overlap but serve
different screens.

---

## Conventions

- Components are `.jsx`; hooks/utils/constants are `.js`.
- `useQueryHistory` persists recent and saved queries in localStorage. Each
  call to the hook holds its own copy of that state, so the shell calls it
  once and hands the result down (`useQueryHistory={() => queryHistoryHook}`
  to the Studio, `queryHistory` to the dashboard). The workspace still calls
  the hook itself and reads the same storage.
- `RelationshipMapper` draws its own D3 force graph and is wrapped in
  `FHIRExplorerErrorBoundary` because graph rendering can throw on malformed
  reference data.

## Out of scope here

- The FHIR client itself, caching, retry → `core/fhir/services/fhirClient`.
- FHIR storage / HAPI → root `CLAUDE.md` (HAPI owns FHIR storage).
- The dead `pages/FHIRExplorerEnhanced.js` — unrelated older page, not this
  module; see `pages/CLAUDE.md`.

## Debugging — symptom → where to look

| Symptom | Look at |
|---|---|
| New view not appearing | View not added to its `*_VIEWS` enum or not wired into `FHIRExplorerApp`'s switch. |
| Dashboard / catalog button lands on the wrong view or an empty Studio | The `onNavigate` call is missing its payload, or the target view ignores `viewPayload`. |
| "N found" equals the page size | `_total=accurate` dropped from the Studio's search. |
| Next Page 404s with "Unknown resource type" | Paging went through `fhirClient.search` instead of `fetchPage(url)`. |
| A view resets mid-query | Something gates `renderCurrentView()` on `fhirData.loading` again. |
| Relationship graph crashes | `RelationshipMapper` malformed-reference handling; error caught by `FHIRExplorerErrorBoundary`. |
| Explorer loads no initial data | `FHIRExplorerApp` `loadInitialData` effect — depends on `FHIRResourceContext` being mounted (route wraps it in `AppProviders`). |
