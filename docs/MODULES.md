# WintEHR Clinical Modules — the pluggable-module platform

A **module** is a self-contained clinical capability that plugs into the
platform through explicit registration points and can be switched off per
deployment without deleting code. Modules are how new domains (flowsheets,
inpatient, oncology, …) get added to WintEHR — and how third parties are
meant to build on it.

The platform grew out of the 2026-07 architecture cleanup
(`ARCHITECTURE_DEBT.md`): every extension seam here was extracted from a
working consumer, never designed speculatively. The pilot module is
**flowsheets** — read it as the living template.

---

## Anatomy of a module

```
backend/api/<key>/                 frontend/src/modules/<key>/
├── models.py    Pydantic models   ├── index.js      the MANIFEST
├── service.py   logic; injected   └── <X>Tab.jsx    lazy-loaded surfaces
│                HAPI client
├── router.py    thin Depends()    backend/tests/api/<key>/
│                stubs, full       └── test_<key>_service.py
│                /api/... prefix
└── __init__.py
```

One module key names both halves. `flowsheets` in a disable list switches
off the backend routers **and** the frontend tabs.

Manifests may contribute (all optional):

- **`tabs`** — patient-chart workspace tabs. `insertAfter: '<tab-id>'`
  places a tab where it clinically belongs (Flowsheet sits beside the MAR);
  omitted or unknown anchors append at the end — a tab never silently
  disappears over a placement typo.
- **`sections`** — panels that live INSIDE a chart tab:
  `{ id, label, icon, color, host, hostable, defaultCollapsed, loader }`.
  `host` is the tab the section belongs to by default (a module's own
  tab, usually); `hostable: true` lets the Command Center tab policy
  place it on another tab for a role (Flowsheet inside Chart Review for
  nurses). The component takes `{ patientId }` and loads its own data —
  it shares nothing with the host tab. Registry:
  `src/components/clinical/workspace/sectionRegistry.js`; what a user
  sees on a tab is `useEffectiveSections(tabId)`. Hosts today: Chart
  Review (eight builtin panels, stacked) and the strip tabs Results,
  Pharmacy and Care Plan (their sub-tabs are builtin sections; a hosted
  section becomes one more sub-tab).
- **`permissions`** — the `User.permissions` entries the module's UI
  assumes (e.g. `['read', 'write']`). Informational: shown on the Command
  Center's Modules tab so an admin sees what a module expects before
  enabling it; the backend still gates its own routes.
- **`accent`** — an external module's own hue, `'#RRGGBB'`, used as the
  `color` of its tabs and pages. Builtin modules register theirs in
  `categoricalAccents.js` instead.
- **`packages`** — the packages the module adds to the build (pass its
  `package.json` `dependencies`); shown on the Modules tab. See "Module
  dependencies".
- **`settings`** — keys of settings this module reads, for display. The
  definitions themselves live in the backend half: a module package may
  ship `settings.py` with `SETTINGS = [SettingDefinition(key="module.<key>.<name>", ...)]`
  (see `backend/api/command_center/settings_registry.py` for the fields).
  They are discovered when routers register and appear on the Command
  Center's Settings tab with the same tiers, secrets and audit as platform
  settings. Keys outside `module.<key>.` are refused.
- **`permissions`** — the `User.permissions` entries the module's UI
  assumes (e.g. `['read', 'write']`). Informational: shown on the Command
  Center's Modules tab so an admin sees what a module expects before
  enabling it; the backend still gates its own routes.
- **`settings`** — keys of settings this module reads, for display. The
  definitions themselves live in the backend half: a module package may
  ship `settings.py` with `SETTINGS = [SettingDefinition(key="module.<key>.<name>", ...)]`
  (see `backend/api/command_center/settings_registry.py` for the fields).
  They are discovered when routers register and appear on the Command
  Center's Settings tab with the same tiers, secrets and audit as platform
  settings. Keys outside `module.<key>.` are refused.
- **`pages`** — top-level routed pages: `{ id, path, label, icon, color,
  description, nav: { section, order }, loader }`. ONE entry yields the
  route (router/router.js) and the app-shell menu item
  (components/navigationRegistry.js) — they cannot drift. Omit `nav` for a
  routed page with no menu presence. Valid `nav.section` keys: `clinical`,
  `analytics`, `tools`, `admin`; a section with no items is dropped from
  the nav entirely.
- **`slots`** — UI rendered INSIDE core components, at published outlet
  points only: `slots: { '<slot-name>': [{ id, order, Component }] }`.
  Published names live in `SLOT_NAMES` (src/modules/index.js), each
  documenting the context props its outlet passes; currently
  `patient-header.chips` (context `{ patient }`) and `summary.cards`
  (context `{ patientId }`; contributions render their own `<Grid item>`).
  Every contribution renders inside its own error boundary with a VISIBLE
  labeled fallback — a broken chip degrades to a small error chip, never a
  blank, never a crashed host. Slot components are the one sanctioned
  eager import in a manifest, so keep them tiny. A new slot name is added
  ONLY together with its `<SlotOutlet>` and only when a contribution needs
  it — never speculatively.

Scaffold a new module with:

```bash
python3 scripts/new-module.py referrals "Referrals"
```

## Registration — four explicit edits

Registration is deliberately explicit, not auto-discovered. An explicit
list is reviewable, gives Vite a static import to code-split, and preserves
registration order (FastAPI route matching and tab order both depend on
order). This mirrors the backend's `ROUTERS` list and the tab registry —
the two extension seams that have proven themselves.

1. **Backend** — `backend/api/routers/__init__.py`, `MODULE_ROUTERS`:
   ```python
   "flowsheets": [
       ("Flowsheets", "api.clinical.flowsheets.router", "router",
        {"tags": ["Flowsheets"]}),
   ],
   ```
   Same entry shape as `ROUTERS`; same per-router failure isolation — a
   broken module degrades to *its own* routers failing, named in
   `/api/health`, never taking anything else down.

2. **Registration test** — `backend/tests/api/test_module_registration.py`,
   `MODULE_PREFIX`: the module's expected URL prefix. The test requires
   this dict's keys to equal `MODULE_ROUTERS`', so a module cannot be
   registered without also being covered by the disable/enable checks.

3. **Frontend** — `frontend/src/modules/index.js`: import the manifest, add
   it to `BUILTIN_MODULES`. Module tabs append to the workspace tab registry and
   become ordinary entries: the strip, keyboard shortcuts, URL routing, and
   the registry coverage tests all pick them up with zero further edits.

4. **Hue** — `frontend/src/themes/categoricalAccents.js`: one accent per
   module in the pluggable-module section (the one-hue-per-domain rule; the
   coverage tests enforce membership). The scaffolded manifest has no
   fallback color, so `moduleLoader.test.js` fails until this lands.

`scripts/new-module.py` prints these edits filled in for the new key; its
output is the source of truth when this list and the script disagree. The
SDK lint boundary needs no edit: it covers every directory under
`src/modules/` except the two non-manifest ones.

## Disabling a module per deployment

| Side | Mechanism | When it applies |
|---|---|---|
| Backend | `WINTEHR_DISABLED_MODULES=flowsheets,other` env var | at startup (runtime) |
| Frontend | `REACT_APP_DISABLED_MODULES=flowsheets,other` build arg | baked at build time |

A disabled module is reported by `GET /api/health` under
`routers.disabled_modules` — deliberately absent, distinct from failed.
Unknown keys in the env var are warned about loudly (a typo must not look
like it worked).

## The rules modules inherit

Modules are not exempt from the platform invariants (root `CLAUDE.md`):

- **FHIR data lives in HAPI** — reached through `HAPIFHIRClient` (backend)
  or `fhirClient`/contexts (frontend). No custom FHIR tables, ever.
  Flowsheet values are plain `Observation`s; the module owns zero tables.
- Non-FHIR state (configs, logs) goes in a **module-owned Postgres schema**
  (the way `cds_hooks.*` and `smart_auth.*` do it).
- Services take an **injected HAPI client** (`hapi_client=None` default) so
  tests construct them with a fake — no `patch()` chains.
- Async everywhere; env-driven URLs; educational platform — synthetic data
  only.
- Frontend surfaces handle all four states (loading / error / empty /
  success) and read tolerantly: real data writes the same concept in
  several shapes (see the flowsheet service's panel-component handling —
  Synthea writes BP as an `85354-9` panel, not standalone observations).

## The module SDK — the import boundary

Module frontend code imports platform APIs from **`src/modules/sdk.js`
only** (lint-enforced: `no-restricted-imports` rejects deep imports from
every module directory; test files are exempt). The SDK re-exports the sanctioned surface —
`fhirClient`, `extractBundleResources`, the patient-data contexts,
`useClinicalWorkflow` + `CLINICAL_EVENTS`, the live-update helpers
(`RESOURCE_EVENTS`, `isRelevantEvent`, `applyResourceEvent`), `useAuth`,
`api`/`buildUrl`, `categoricalAccents`, `getSeverityColor`. Third-party packages (react,
@mui/*, date-fns) are imported directly, versioned by package.json.

**Live updates.** Every FHIR write is broadcast to every open session
(`backend/api/CLAUDE.md` § WebSocket). A backend module gets this for free by
writing through `HAPIFHIRClient`; it adds no notify calls. A frontend surface
that reads through the patient-data contexts updates by itself; one that
holds its own fetched data lists its resource types in the scaffolded
`WATCHED_TYPES` and refetches. The flowsheets pilot predates this and still
refetches only on its own writes.

This boundary is what makes out-of-repo modules viable: core internals can
move freely while the SDK holds its contract. Additions to the SDK are API
decisions; removals are breaking changes for every module ever written.
The backend equivalent is the documented pattern (injected
`HAPIFHIRClient`, `get_db_session`) rather than a wrapper.

## External modules — build-time composition

A module can live in its own repository and be included by any deployment
that wants it. The platform's repository never contains it: nothing a
composition writes is tracked by git.

1. Scaffold it: `python3 scripts/new-module.py <key> "<Label>" --standalone`
   → a `wintehr-module-<key>/` layout: `module.json` (key, label,
   `backendTarget`, router entries, optional `exclude`) + `frontend/`
   (with a `package.json`) + `backend/`.
2. Compose it: copy `wintehr.modules.example.json` to `wintehr.modules.json`
   (untracked) and list the module, then run `python3 scripts/sync-modules.py`.
   A source is a local path or a git URL:
   `git+<url>[@<ref>][#subdirectory=<path>]`. The subdirectory form is for a
   module that is one directory of a larger application repository.
3. Install what it declares: `cd frontend && npm run modules:install`.
4. Build as normal. Disable keys work identically for external modules.
   `python3 scripts/sync-modules.py --reset` takes every composed module out
   again.

What the sync writes, all untracked:

| Written | Why it stays out of git |
|---|---|
| `frontend/src/modules/<key>/`, `backend/<backendTarget>/` | each carries a `.gitignore` containing `*`, and a `.wintehr-external.json` marker (source, commit) that lint and the design ratchet read |
| `frontend/src/modules/registry.generated.js`, `backend/api/routers/modules_generated.py` | gitignored; both loaders treat a missing registry as "no external modules" |
| `wintehr.modules.lock.json` | gitignored; records each module's source, resolved commit, target directories and declared packages. `--reset` and the next sync use it to remove what is no longer listed |
| `backend/requirements.modules.txt` | gitignored; the Python packages composed modules declare |

Symlinks inside a module source are followed when it is copied, so a module
directory can link to code that lives elsewhere in its own repository instead
of duplicating it. `exclude` in `module.json` lists file or directory name
patterns to leave out (tests that need the module's own tooling, for example).
An external module can never take a builtin module's key or directory.

### Module dependencies

A module that needs packages the platform does not ship declares them; it
does not rely on someone editing the platform's `package.json`.

`frontend/package.json` in the module:

```json
{
  "name": "@wintehr-module/<key>",
  "private": true,
  "dependencies":     { "three": "^0.170.0" },
  "peerDependencies": { "react": "^18.2.0", "@mui/material": "^5.15.0" }
}
```

- **`dependencies`** are what the module adds. `frontend/package.json`
  declares `src/modules/*` as an npm workspace, so one `npm install`
  resolves the platform and every composed module in a single tree: a
  package both want in compatible ranges is installed once.
- **`peerDependencies`** are what the module expects the host to provide.
  Libraries with page-wide state — React, React DOM, the router, MUI,
  Emotion — may ONLY be peers. The sync refuses a module that lists one
  under `dependencies`.
- **The manifest should expose them**: `packages: pkg.dependencies` puts the
  list on the Command Center's Modules tab.

Three checks, at three moments:

| When | What | Fails on |
|---|---|---|
| `sync-modules.py` | the declaration | wrong package name, not private, a host-owned library under `dependencies`; prints what each module adds, shares with core, and expects from the host; warns when two modules declare one package with different ranges |
| `npm run modules:install` | the install | npm errors |
| `npm run lint:modules` (CI) | the result | a declared package not installed; a second copy of a host-owned library; a peer range the host's version does not satisfy. Lists any other package installed twice |

**Lockfiles.** `frontend/package-lock.json` is the platform's and stays as
committed. `npm run modules:install` saves a composition's resolution beside
it as `package-lock.modules.json` (untracked) and restores the tracked file;
the next install, and the Docker images, start from the composition's lock
when it exists, so one composition installs the same versions each time. In
a composed checkout use `npm run modules:install`, not a bare `npm install`,
which would write module packages into the tracked lock.

**Backend.** A module's `backend/requirements.txt` is collected into
`backend/requirements.modules.txt`, which the backend images install when it
is present. There is no conflict check for Python packages yet; pip reports
incompatibilities at image build.

### What a composed module is held to

| Rule | Builtin module | Composed external module |
|---|---|---|
| SDK import boundary | `npm run lint` and `npm run lint:modules` | `npm run lint:modules` |
| House lint style, design ratchet | yes | no — its own repository lints it; `.wintehr-external.json` marks it as composed |
| Accent colour | registered in `categoricalAccents.js` | declared as `accent: '#RRGGBB'` in the manifest (it cannot edit this repository's theme) |
| Tests | this repository's suites | its vendored tests run in this repository's Vitest and pytest after composition |
| Registration test | listed in `MODULE_PREFIX` | covered generically: must load, contribute routes, and honour the off switch |

The boundary is computed per module directory
(`frontend/eslint.module-boundary.mjs`), so it holds for TypeScript and at
any nesting depth, and a module cannot switch it off with a disable comment:
`lint:modules` ignores inline directives. The few sanctioned crossings by
builtin modules are listed in that file.

**Proven by round-trips.** Flowsheets was extracted into a standalone repo
layout, deleted from every builtin registry, and composed back purely as an
external module. Patient4D (a TypeScript application with a three.js view,
maintained in its own repository) was composed from a subdirectory of that
repository with its own declared packages: the production build, both test
suites and the module checks passed with it in the tree, and `git status`
showed none of it.

## Other extension mechanisms (often the better fit)

A workspace module is not always the right tool. In order of preference:

- **External CDS service** — register by URL at runtime, zero code in this
  repo. The strongest plugin surface WintEHR has.
- **SMART on FHIR app** — a separate codebase entirely, sharing only FHIR.
  Backend OAuth2/PKCE stack is live (`api/smart/`).
- **Visual-builder CDS service / CQL** — built from the UI, stored as data.
- **Clinical module** (this document) — when the capability needs its own
  workspace surface or server-side workflow logic.

## Module inventory

| Key | What it is | Frontend surface | Status |
|---|---|---|---|
| `flowsheets` | Nursing vitals flowsheet (time × vital grid over Observations) | Flowsheet tab | pilot — live |
| `omop-sync` | FHIR to OMOP CDM v5.4 sync: a separate worker container (compose profile `omop`) plus a read-only status API. `docs/modules/OMOP_SYNC.md` | none yet (API only) | live (PR #420) |
| `inpatient` | Census board (admitted + recent stays over Encounters) | Unit Census page + patient-header bed chip (first slot contribution) | live |
| `imaging` | DICOM services + imaging studies (needs a dcm4chee VNA) | Imaging tab (core, for now) | converted from core |
| `ai-tools` | UI Composer + Clinical Canvas (need LLM API keys) | — | converted from core |
| `quality-analytics` | Quality measures + analytics reporting | Population Health nav section (Analytics / Quality / Care Gaps pages) | full module (backend + pages) |
| `scheduling` | Scheduling | Schedule page + nav item | full module (backend + pages) |
| `questionnaires` | Questionnaires | — | converted from core |
| `command-center` | Admin console: status, settings, jobs, logs, tab/section policy, roles, SMART apps, module management, control plane, readiness, audit (`docs/COMMAND_CENTER.md`) | Command Center page in the Administration nav section | live — slices 1–12 shipped |

`scheduling` and `quality-analytics` are fully coherent since Phase 1 of
the platform roadmap: one key removes their backend routers, routes, and
nav items together (page components stay in `src/pages/` — Phase 1 moved
ownership, not files). `imaging` and `ai-tools` remain backend-only keys:
ai-tools has no dedicated frontend surface, and the Imaging tab stays core
until a concrete need moves it (tab placement via `insertAfter` now exists,
so the old end-of-strip objection is gone — it is simply not yet worth the
churn).

## Roadmap seams (grown one concrete module at a time)

Deliberately NOT built yet — each gets extracted when its first real
consumer arrives, never speculatively (two pre-platform "unifying layers"
died unadopted; see `ARCHITECTURE_DEBT.md` §F2):

- **Order-type registry + safety-rule providers** — first needed by an
  oncology/chemo module; the largest lift, touching CPOE.
- **Conditional tab visibility** (predicate on patient context) — specialty
  modules whose tabs only apply to some patients.
