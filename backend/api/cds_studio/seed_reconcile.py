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

from .visual_service_config import VisualServiceConfig, runs_on_cql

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


async def migrate_legacy_condition_trees(db) -> List[str]:
    """Turn `condition-based` rows (the pre-phase-3 visual tree) into
    `rule-based` rows: the tree becomes a rule document and compiles to CQL,
    so one engine runs everything (design doc §6, phase 3). A tree the
    converter cannot express is left alone and logged with the reason; the
    Python evaluator still runs it until someone rebuilds it in the Studio.
    Returns the service ids migrated. Commits.
    """
    from .rule_legacy import from_condition_tree
    from .visual_builder_service import compile_rule_document, valueset_codes_for_rule

    rows = (await db.execute(
        select(VisualServiceConfig).where(VisualServiceConfig.service_type == "condition-based")
    )).scalars().all()
    migrated: List[str] = []
    for service in rows:
        if not is_evaluable_condition_tree(service.conditions):
            continue  # the legacy `{"field": ...}` rows; reconcile logs them
        conversion = from_condition_tree(service.conditions, service.card_config or {})
        if conversion.rule is None:
            logger.warning("Visual service %s stays on the condition tree: %s", service.service_id, "; ".join(conversion.issues))
            continue
        rule = dict(conversion.rule)
        rule.pop("card", None)
        try:
            service.conditions, service.cql_source = compile_rule_document(
                rule, service.card_config or {}, service_id=service.service_id, hook_type=service.hook_type,
                valueset_codes=await valueset_codes_for_rule(rule, db),
            )
        except Exception as exc:  # noqa: BLE001 — HTTPException(400) or anything else: keep the row runnable
            logger.warning("Visual service %s stays on the condition tree: %s", service.service_id, getattr(exc, "detail", exc))
            continue
        service.service_type = "rule-based"
        service.library_canonical_url = None
        service.plan_definition_canonical_url = None
        migrated.append(service.service_id)
        logger.info("Migrated visual service %s to a rule document (%s)", service.service_id,
                    "; ".join(conversion.issues) if conversion.issues else "clean")
    if migrated:
        await db.commit()
    return migrated


async def materialize_rule_services(db, hapi: HAPIFHIRClient) -> List[str]:
    """Give every ACTIVE rule-based row that has no Library yet (seeded rows,
    rows just migrated) its Library + PlanDefinition, at the stable deploy
    version, and drop the `vb-*` PlanDefinition a migrated row used to have.
    Returns the service ids materialised. Commits per row.
    """
    from .cql_artifact_builder import materialize_cql_service
    from .visual_builder_service import compile_rule_document, valueset_codes_for_rule

    rows = (await db.execute(
        select(VisualServiceConfig).where(
            VisualServiceConfig.status == "ACTIVE", VisualServiceConfig.service_type == "rule-based",
        )
    )).scalars().all()
    done: List[str] = []
    for service in rows:
        if service.plan_definition_canonical_url and service.library_canonical_url:
            try:
                await hapi.read("PlanDefinition", service.plan_definition_canonical_url.rsplit("/", 1)[-1])
                continue
            except FHIRClientError as exc:
                if exc.status_code != 404:
                    raise
        try:
            if not service.cql_source:
                service.conditions, service.cql_source = compile_rule_document(
                    service.conditions, service.card_config or {}, service_id=service.service_id, hook_type=service.hook_type,
                    valueset_codes=await valueset_codes_for_rule(service.conditions, db),
                )
            artifacts = await materialize_cql_service(
                service_id=service.service_id, name=service.name, description=service.description,
                hook_type=service.hook_type, cql_source=service.cql_source, card_config=service.card_config or {},
                prefetch_config=service.prefetch_config, visual_service_db_id=service.id,
                stable=True, library_version=f"1.0.{service.version or 0}",
            )
        except Exception as exc:  # noqa: BLE001 — one bad row must not stop the rest
            logger.error("Could not materialise rule service %s: %s", service.service_id, getattr(exc, "detail", exc))
            continue
        service.library_canonical_url = artifacts.library_canonical_url
        service.plan_definition_canonical_url = artifacts.plan_definition_canonical_url
        await db.commit()
        try:
            await hapi.delete("PlanDefinition", f"vb-{service.service_id}")
        except FHIRClientError as exc:
            if exc.status_code not in (404, 410):
                logger.warning("Could not delete PlanDefinition/vb-%s: %s", service.service_id, exc)
        done.append(service.service_id)
        logger.info("Materialised rule service %s as %s", service.service_id, artifacts.library_canonical_url)
    return done


async def reconcile_visual_services(db, hapi: HAPIFHIRClient) -> List[str]:

    """Make every ACTIVE row a service HAPI knows: migrate condition trees to
    rule documents, materialise rule rows that have no Library, and create the
    missing `vb-*` PlanDefinitions for whatever still runs on the Python
    evaluator. Returns the service ids fixed.

    Raises if HAPI cannot be reached at all (so the caller can retry); a
    failure on one service is logged and the rest continue.
    """
    from .visual_builder_service import build_visual_plan_definition

    fixed: List[str] = []
    fixed += await migrate_legacy_condition_trees(db)
    fixed += await materialize_rule_services(db, hapi)

    rows = (await db.execute(
        select(VisualServiceConfig).where(VisualServiceConfig.status == "ACTIVE")
    )).scalars().all()

    for service in rows:
        if runs_on_cql(service.service_type):
            continue  # CQL-executed rows own a PlanDefinition from their save step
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


# One reconcile per deployment, not one per uvicorn worker: the prod profile
# starts several workers and each ran the migration on wintehrdev (same end
# state, since every step is idempotent, but four Library uploads per seed).
_ADVISORY_LOCK_KEY = 0x6364735F72756C65  # "cds_rule"


async def _run_with_retries(session_factory: Callable, hapi: HAPIFHIRClient) -> None:
    from sqlalchemy import text

    for attempt in range(1, _ATTEMPTS + 1):
        try:
            async with session_factory() as db:
                got_lock = (await db.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": _ADVISORY_LOCK_KEY})).scalar()
                if not got_lock:
                    logger.info("CDS seed reconcile: another worker holds the lock, skipping")
                    return
                try:
                    fixed = await reconcile_visual_services(db, hapi)
                finally:
                    await db.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": _ADVISORY_LOCK_KEY})
            if fixed:
                logger.info("CDS seed reconcile: fixed %s", ", ".join(fixed))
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
