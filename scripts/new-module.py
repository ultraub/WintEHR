#!/usr/bin/env python3
"""
Scaffold a new WintEHR clinical module (docs/MODULES.md).

    python3 scripts/new-module.py referrals "Referrals"

Generates the module skeleton on both sides of the stack:

    backend/api/<key>/            models.py, service.py, router.py, __init__.py
    backend/tests/api/<key>/      test_<key>_service.py, __init__.py
    frontend/src/modules/<key>/   index.js (manifest), <Pascal>Tab.jsx

then prints the registration edits that wire it in. Registration is
deliberately explicit (not auto-discovered) — see docs/MODULES.md for why.
The printed list is the source of truth for those edits: when a new
registration point appears, add it HERE so docs and agent skills that say
"follow what the scaffold prints" stay correct.

The generated code follows the platform patterns: full /api/... prefix in
the router file, service with an injected HAPI client, thin Depends()
stubs, tab manifest with a lazy chunk. Delete what a given module doesn't
need — a backend-only module has no frontend dir and vice versa.
"""

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent


def pascal(key: str) -> str:
    return "".join(part.capitalize() for part in re.split(r"[-_]", key))


def camel(key: str) -> str:
    """Accent key in categoricalAccents — camelCase, like its neighbours."""
    p = pascal(key)
    return p[0].lower() + p[1:]


def write(path: Path, content: str) -> None:
    # A standalone module is scaffolded wherever the command is run, which is
    # normally outside this repository.
    shown = path.relative_to(REPO) if path.is_relative_to(REPO) else path
    if path.exists():
        print(f"  SKIP (exists): {shown}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    print(f"  wrote: {shown}")


def main() -> None:
    argv = [a for a in sys.argv[1:] if a != "--standalone"]
    standalone = "--standalone" in sys.argv
    if len(argv) < 2:
        print(__doc__)
        print("\nAdd --standalone to scaffold an EXTERNAL module repo layout")
        print("(module.json + frontend/ + backend/) in ./wintehr-module-<key>/,")
        print("composable via wintehr.modules.json + scripts/sync-modules.py.")
        sys.exit(1)
    key, label = argv[0], argv[1]
    if not re.fullmatch(r"[a-z][a-z0-9-]*", key):
        sys.exit(f"module key must be kebab-case, got: {key!r}")
    pkg = key.replace("-", "_")
    cls = pascal(key)
    accent = camel(key)

    if standalone:
        repo_dir = Path.cwd() / f"wintehr-module-{key}"
        be = repo_dir / "backend"
        te = None  # tests ride inside backend/ for standalone modules
        fe = repo_dir / "frontend"
        print(f"Scaffolding STANDALONE module repo '{key}' ({label}) at {repo_dir}:")
        write(repo_dir / "module.json", json.dumps({
            "key": key,
            "label": label,
            "backendTarget": f"api/{pkg}",
            "routers": [{"name": label, "module": "router",
                         "attr": "router", "tags": [label]}],
        }, indent=2) + "\n")
        # Declared packages (docs/MODULES.md, "Module dependencies"): what this
        # module adds goes under dependencies; host-owned libraries are peers.
        write(repo_dir / "frontend" / "package.json", json.dumps({
            "name": f"@wintehr-module/{key}",
            "version": "0.1.0",
            "private": True,
            "dependencies": {},
            "peerDependencies": {
                "@mui/icons-material": "^5.15.0",
                "@mui/material": "^5.15.0",
                "react": "^18.2.0",
                "react-dom": "^18.2.0",
            },
        }, indent=2) + "\n")
        write(repo_dir / "README.md", f"""# wintehr-module-{key}

A WintEHR clinical module ({label}). Compose into a WintEHR deployment by
adding to its wintehr.modules.json and running scripts/sync-modules.py —
see docs/MODULES.md in the WintEHR repo.

Frontend code imports platform APIs from '../sdk' ONLY (the module SDK);
after vendoring, that path resolves to src/modules/sdk.js in the host.
""")
    else:
        be = REPO / "backend" / "api" / pkg
        te = REPO / "backend" / "tests" / "api" / pkg
        fe = REPO / "frontend" / "src" / "modules" / key
        print(f"Scaffolding module '{key}' ({label}):")

    write(be / "__init__.py", "")
    write(be / "models.py", f'''"""{label} request/response models."""

from typing import Optional

from pydantic import BaseModel


class ExampleResponse(BaseModel):
    message: str
    detail: Optional[str] = None
''')
    write(be / "service.py", f'''"""{label} business logic.

Module of the pluggable-module platform (docs/MODULES.md). Services take
an injected HAPI client; FHIR data lives in HAPI, never in custom tables.
"""

from __future__ import annotations

import logging
from typing import Optional

from services.hapi_fhir_client import HAPIFHIRClient

from .models import ExampleResponse

logger = logging.getLogger(__name__)


class {cls}Service:
    """{label} operations over HAPI FHIR (one injected client)."""

    def __init__(self, hapi_client: Optional[HAPIFHIRClient] = None):
        self.hapi = hapi_client or HAPIFHIRClient()

    async def example(self) -> ExampleResponse:
        return ExampleResponse(message="{label} module is alive")


def get_{pkg}_service() -> {cls}Service:
    """FastAPI dependency — one service per request."""
    return {cls}Service()
''')
    write(be / "router.py", f'''"""{label} HTTP surface — thin stubs over {cls}Service.

Registers via MODULE_ROUTERS in api/routers/__init__.py; disable per
deployment with WINTEHR_DISABLED_MODULES={key}.
"""

from fastapi import APIRouter, Depends

from .models import ExampleResponse
from .service import {cls}Service, get_{pkg}_service

router = APIRouter(prefix="/api/{key}", tags=["{label}"])

# AUTH IS A DECISION, not a default: this scaffold route is open. Before
# adding real endpoints decide who may call them and add
# `Depends(get_current_user)` (api.auth.service) — see backend/api/auth/CLAUDE.md.


@router.get("/example", response_model=ExampleResponse)
async def example(service: {cls}Service = Depends(get_{pkg}_service)):
    return await service.example()
''')
    if te is None:
        te = be / "tests"
    write(te / "__init__.py", "")
    write(te / f"test_{pkg}_service.py", f'''"""{cls}Service tests — inject a fake HAPI client, no patch()."""

from unittest.mock import AsyncMock

import pytest

from api.{pkg}.service import {cls}Service


@pytest.mark.asyncio
async def test_example():
    svc = {cls}Service(hapi_client=AsyncMock())
    result = await svc.example()
    assert result.message
''')
    if standalone:
        # An external module cannot edit the host's theme or package.json:
        # it brings its own accent and exposes the packages it declares.
        # Written first: write() skips a file that exists, so the builtin
        # manifest below does not replace this one.
        write(fe / "index.js", f'''/**
 * {label} module manifest (docs/MODULES.md, "External modules"). The module
 * key matches the backend router key so one name disables both halves.
 */

import {{ Extension as {cls}Icon }} from '@mui/icons-material';
import pkg from './package.json';

// This module's own hue. Pick one no other domain uses.
const ACCENT = '#64748B';

const {pkg}Module = {{
  id: '{key}',
  accent: ACCENT,
  // What this module adds to the build; shown on the Command Center's Modules tab.
  packages: pkg.dependencies,
  tabs: [
    {{
      id: '{key}',
      label: '{label}',
      icon: {cls}Icon,
      color: ACCENT,
      description: '{label} module',
      loader: () => import(/* webpackChunkName: "module-{key}" */ './{cls}Tab'),
    }},
  ],
}};

export default {pkg}Module;
''')
    write(fe / "index.js", f'''/**
 * {label} module manifest (docs/MODULES.md). The module key matches the
 * backend MODULE_ROUTERS key so one name disables both halves.
 */

import {{ Extension as {cls}Icon }} from '@mui/icons-material';
import {{ categoricalAccents }} from '../sdk';

const {pkg}Module = {{
  id: '{key}',
  tabs: [
    {{
      id: '{key}',
      label: '{label}',
      icon: {cls}Icon,
      // No fallback on purpose: until the accent is registered this is
      // undefined and moduleLoader.test.js fails, instead of the module
      // silently borrowing another domain's hue.
      color: categoricalAccents.{accent},
      description: '{label} module',
      loader: () => import(/* webpackChunkName: "module-{key}" */ './{cls}Tab'),
    }},
  ],
}};

export default {pkg}Module;
''')
    write(fe / f"{cls}Tab.jsx", f'''/**
 * {cls}Tab — {label} workspace tab (module '{key}').
 *
 * Handle all four states: loading, error, empty, success.
 */

import React, {{ useEffect, useState }} from 'react';
import {{ Alert, Box, Typography }} from '@mui/material';
import {{ RESOURCE_EVENTS, isRelevantEvent, useClinicalWorkflow }} from '../sdk';

// The FHIR resource types this tab shows, e.g. ['ServiceRequest']. The
// server broadcasts every write to them, from any session, and the chart
// already subscribes to the open patient. List the types here and another
// user's change reaches this tab without a reload.
const WATCHED_TYPES = [];

const {cls}Tab = ({{ patientId, currentPatient }}) => {{
  const effectivePatientId = patientId || currentPatient?.id;
  const {{ subscribe }} = useClinicalWorkflow();
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {{
    if (!effectivePatientId || WATCHED_TYPES.length === 0) return undefined;
    const stops = RESOURCE_EVENTS.map((eventType) =>
      subscribe(eventType, (event) => {{
        if (isRelevantEvent(eventType, event, effectivePatientId, WATCHED_TYPES)) {{
          setRefreshKey((key) => key + 1);
        }}
      }}),
    );
    return () => stops.forEach((stop) => stop());
  }}, [effectivePatientId, subscribe]);

  useEffect(() => {{
    // Fetch this tab's data here. refreshKey changes whenever any session
    // writes one of WATCHED_TYPES for this patient, which reruns the fetch.
  }}, [effectivePatientId, refreshKey]);

  if (!effectivePatientId) {{
    return <Alert severity="info" sx={{{{ m: 2 }}}}>Pick a patient.</Alert>;
  }}

  return (
    <Box sx={{{{ p: 2 }}}}>
      <Typography variant="h6">{label}</Typography>
      <Typography variant="body2" color="text.secondary">
        Module scaffold — build the real surface here.
      </Typography>
    </Box>
  );
}};

export default {cls}Tab;
''')

    if standalone:
        print(f"""
Standalone module scaffolded. Develop it as its own repo, then compose it
into a WintEHR deployment:

    wintehr.modules.json:
        {{ "key": "{key}", "source": "git+<your-repo-url>@<ref>" }}
        (or a local path while developing)

    python3 scripts/sync-modules.py              # composes it (nothing tracked changes)
    cd frontend && npm run modules:install       # installs what package.json declares
    npm run lint:modules                         # SDK boundary + dependency check

Platform imports must come from '../sdk'. Packages the module adds go in
frontend/package.json under dependencies; React, MUI and the other
host-owned libraries stay under peerDependencies.""")
        return

    print(f"""
Now wire it in (four explicit edits — see docs/MODULES.md):

1. backend/api/routers/__init__.py — add to MODULE_ROUTERS:
       "{key}": [
           ("{label}", "api.{pkg}.router", "router", {{"tags": ["{label}"]}}),
       ],

2. backend/tests/api/test_module_registration.py — add to MODULE_PREFIX
   (the test requires its keys to equal MODULE_ROUTERS'):
       "{key}": "/api/{key}",

3. frontend/src/modules/index.js — import and list the manifest:
       import {accent} from './{key}';
       const BUILTIN_MODULES = [..., {accent}];

4. frontend/src/themes/categoricalAccents.js — give the module its own hue
   (key: {accent}) in the pluggable-module section. Until this lands the
   tab has no color and moduleLoader.test.js fails — that is intended.

Then verify:
    cd backend  && pytest tests/api/test_module_registration.py tests/api/{pkg} -v
    cd frontend && npx vitest run src/modules src/core/fhir/__tests__/registryCoverage.test.js && npx eslint src/modules

and add the module to docs/MODULES.md's inventory table.""")


if __name__ == "__main__":
    main()
