"""OMOP sync status — the API half of the optional `omop-sync` module.

The sync itself runs in its own container (`backend/omop_sync/`, compose
profile `omop`). This router only reports on it, reading the OMOP database
the worker writes. Registered via MODULE_ROUTERS; disable with
WINTEHR_DISABLED_MODULES=omop-sync.
"""

from __future__ import annotations

from typing import Any, Dict

import asyncpg
from fastapi import APIRouter, Depends

from api.auth.service import get_current_user
from omop_sync.config import Config
from omop_sync.worker import status as worker_status

router = APIRouter(prefix="/api/omop-sync", tags=["OMOP Sync"])


@router.get("/status")
async def get_status(_user=Depends(get_current_user)) -> Dict[str, Any]:
    """Row counts, vocabulary state and recent runs. Never creates anything:
    when the worker has not run yet this says so instead of failing."""
    try:
        conn = await asyncpg.connect(Config.from_env().database_url, timeout=5)
    except Exception as exc:  # noqa: BLE001 — any failure means "not set up"
        return {"available": False, "reason": f"OMOP database not reachable: {type(exc).__name__}"}
    try:
        if await conn.fetchval("SELECT to_regclass('sync.run')") is None:
            return {"available": False, "reason": "the sync worker has not initialised the database"}
        report = await worker_status(conn)
        report["unmapped"] = [dict(r) for r in await conn.fetch(
            "SELECT system, code, resource_type, display, occurrences FROM sync.unmapped "
            "ORDER BY occurrences DESC LIMIT 25")]
        last = await conn.fetchrow("SELECT counts FROM sync.run WHERE status = 'succeeded' "
                                   "AND kind <> 'reconcile' ORDER BY run_id DESC LIMIT 1")
        report["last_counts"] = last["counts"] if last else None
        return {"available": True, **report}
    finally:
        await conn.close()
