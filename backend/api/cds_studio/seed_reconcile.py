"""Give seeded visual services the PlanDefinition the deploy step would have made.

`postgres-init/07_cds_visual_builder_seed.sql` inserts example services as
ACTIVE rows in `cds_visual_builder.service_configs`. The Studio registry and
the CDS Hooks discovery document are built from HAPI PlanDefinitions, so a row
with no `vb-{service_id}` PlanDefinition is invisible: not listed, never fired.
Until this module existed every fresh deployment shipped its examples that way.

At startup (main.py) this looks for ACTIVE condition-tree services whose
PlanDefinition is missing and PUTs one with the same builder the deploy
endpoint uses. PUT to a fixed id is idempotent, so several uvicorn workers
running it at once is harmless. HAPI may still be warming up when the backend
starts, so it retries for a while instead of failing once.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Callable, List, Optional

from sqlalchemy import select

from services.hapi_fhir_client import FHIRClientError, HAPIFHIRClient

from .visual_service_config import VisualServiceConfig, is_cql_service_type

logger = logging.getLogger(__name__)

_ATTEMPTS = 30          # × _DELAY_SECONDS ≈ 5 minutes of HAPI start-up grace
_DELAY_SECONDS = 10


def is_evaluable_condition_tree(conditions) -> bool:
    """True when `conditions` is the group/condition tree VisualServiceProvider reads."""
    if not isinstance(conditions, list) or not conditions:
        return False

    def ok(node) -> bool:
        if not isinstance(node, dict):
            return False
        if node.get("type") == "group":
            return bool(node.get("conditions")) and all(ok(c) for c in node["conditions"])
        return node.get("type") == "condition" and bool(node.get("dataSource")) and bool(node.get("operator"))

    return all(ok(n) for n in conditions)


async def reconcile_visual_services(db, hapi: HAPIFHIRClient) -> List[str]:

    """Create the missing `vb-*` PlanDefinitions. Returns the service ids fixed.

    Raises if HAPI cannot be reached at all (so the caller can retry); a
    failure on one service is logged and the rest continue.
    """
    from .visual_builder_service import build_visual_plan_definition

    rows = (await db.execute(
        select(VisualServiceConfig).where(VisualServiceConfig.status == "ACTIVE")
    )).scalars().all()

    fixed: List[str] = []
    for service in rows:
        if is_cql_service_type(service.service_type):
            continue  # CQL rows own a PlanDefinition from their save step
        if not is_evaluable_condition_tree(service.conditions):
            # The pre-Dec-2026 seed wrote `{"field": ...}` rows no evaluator
            # reads. Listing them would show six "Active" services that can
            # never fire; leave them invisible and say why once.
            logger.warning(
                "Visual service %s has a legacy condition shape and cannot run; "
                "delete the row or recreate it in CDS Studio", service.service_id,
            )
            continue

        plan_def_id = f"vb-{service.service_id}"
        try:
            await hapi.read("PlanDefinition", plan_def_id)
            continue
        except FHIRClientError as exc:
            if exc.status_code != 404:
                raise
        try:
            await hapi.update("PlanDefinition", plan_def_id, build_visual_plan_definition(service))
            fixed.append(service.service_id)
            logger.info("Seeded PlanDefinition/%s for visual service %s", plan_def_id, service.service_id)
        except Exception as exc:  # noqa: BLE001 — one bad row must not stop the rest
            logger.error("Could not create PlanDefinition/%s: %s", plan_def_id, exc)
    return fixed


async def _run_with_retries(session_factory: Callable, hapi: HAPIFHIRClient) -> None:
    for attempt in range(1, _ATTEMPTS + 1):
        try:
            async with session_factory() as db:
                fixed = await reconcile_visual_services(db, hapi)
            if fixed:
                logger.info("CDS seed reconcile: created PlanDefinitions for %s", ", ".join(fixed))
            return
        except Exception as exc:  # noqa: BLE001 — HAPI/DB not ready yet
            if attempt == _ATTEMPTS:
                logger.warning("CDS seed reconcile gave up after %d attempts: %s", attempt, exc)
                return
            await asyncio.sleep(_DELAY_SECONDS)


def start(session_factory: Optional[Callable] = None, hapi: Optional[HAPIFHIRClient] = None) -> asyncio.Task:
    """Schedule the reconcile in the background; never blocks start-up."""
    if session_factory is None:
        from database import async_session_maker
        session_factory = async_session_maker
    return asyncio.create_task(_run_with_retries(session_factory, hapi or HAPIFHIRClient()))
