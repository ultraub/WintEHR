"""Make every visual service a rule HAPI can run — at start-up (main.py).

Two stages, one worker per deployment (Postgres advisory lock):

1. `migrate_legacy_condition_trees`: every row that is not `cql-based` /
   `rule-based` carries the retired visual condition tree. The ones
   `rule_legacy.from_condition_tree` can express become `rule-based` rows
   (document in `conditions`, CQL in `cql_source`). The rest cannot run any
   more (the Python evaluator is gone, rule engine phase 3b): they are set
   INACTIVE, their `vb-*` PlanDefinition is removed so discovery stops
   listing them, and the reason is logged once.
2. `materialize_rule_services`: every ACTIVE `rule-based` row with no
   Library — the seeds in `postgres-init/07_cds_visual_builder_seed.sql`,
   rows just migrated — gets its stable Library + PlanDefinition.

Every step is idempotent. HAPI may still be warming up when the backend
starts, so the run retries for a while instead of failing once.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Callable, List, Optional

from sqlalchemy import select

from services.hapi_fhir_client import FHIRClientError, HAPIFHIRClient

from .visual_service_config import CQL_EXECUTED_SERVICE_TYPES, VisualServiceConfig

logger = logging.getLogger(__name__)

_ATTEMPTS = 30          # × _DELAY_SECONDS ≈ 5 minutes of HAPI start-up grace
_DELAY_SECONDS = 10


def is_evaluable_condition_tree(conditions) -> bool:
    """True when `conditions` is the group/condition tree the retired visual builder wrote."""
    if not isinstance(conditions, list) or not conditions:
        return False

    def ok(node) -> bool:
        if not isinstance(node, dict):
            return False
        if node.get("type") == "group":
            return bool(node.get("conditions")) and all(ok(c) for c in node["conditions"])
        return node.get("type") == "condition" and bool(node.get("dataSource")) and bool(node.get("operator"))

    return all(ok(n) for n in conditions)


async def _retire(service, hapi: Optional[HAPIFHIRClient], reason: str) -> None:
    """A tree no rule can express: stop listing it rather than claim it runs."""
    if service.status == "ACTIVE":
        service.status = "INACTIVE"
    if hapi is not None:
        try:
            await hapi.delete("PlanDefinition", f"vb-{service.service_id}")
        except FHIRClientError as exc:
            if exc.status_code not in (404, 410):
                logger.warning("Could not delete PlanDefinition/vb-%s: %s", service.service_id, exc)
    logger.warning("Visual service %s cannot run and was set INACTIVE: %s. Rebuild it in the Rule Builder.",
                   service.service_id, reason)


async def migrate_legacy_condition_trees(db, hapi: Optional[HAPIFHIRClient] = None) -> List[str]:
    """Turn every row that still carries the retired visual condition tree
    into a `rule-based` row: the tree becomes a rule document and compiles to
    CQL, so one engine runs everything (design doc §6). A tree the converter
    cannot express is set INACTIVE and its `vb-*` PlanDefinition removed.
    Returns the service ids migrated. Commits.
    """
    from .rule_legacy import from_condition_tree
    from .visual_builder_service import compile_rule_document, valueset_codes_for_rule

    rows = (await db.execute(
        select(VisualServiceConfig).where(VisualServiceConfig.service_type.notin_(list(CQL_EXECUTED_SERVICE_TYPES)))
    )).scalars().all()
    migrated: List[str] = []
    changed = False
    for service in rows:
        if service.service_type in CQL_EXECUTED_SERVICE_TYPES:
            continue
        if not is_evaluable_condition_tree(service.conditions):
            await _retire(service, hapi, "the pre-Dec-2026 seed shape no evaluator ever read")
            changed = True
            continue
        conversion = from_condition_tree(service.conditions, service.card_config or {})
        if conversion.rule is None:
            await _retire(service, hapi, "; ".join(conversion.issues))
            changed = True
            continue
        rule = dict(conversion.rule)
        rule.pop("card", None)
        try:
            service.conditions, service.cql_source = compile_rule_document(
                rule, service.card_config or {}, service_id=service.service_id, hook_type=service.hook_type,
                valueset_codes=await valueset_codes_for_rule(rule, db),
            )
        except Exception as exc:  # noqa: BLE001 — HTTPException(400) or anything else
            await _retire(service, hapi, str(getattr(exc, "detail", exc)))
            changed = True
            continue
        service.service_type = "rule-based"
        service.library_canonical_url = None
        service.plan_definition_canonical_url = None
        migrated.append(service.service_id)
        changed = True
        logger.info("Migrated visual service %s to a rule document (%s)", service.service_id,
                    "; ".join(conversion.issues) if conversion.issues else "clean")
    if changed:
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
    """Migrate the retired trees, then materialise rule rows that have no
    Library. Returns the service ids changed. Raises if HAPI cannot be
    reached at all (so the caller can retry); a failure on one service is
    logged and the rest continue.
    """
    fixed = await migrate_legacy_condition_trees(db, hapi)
    fixed += await materialize_rule_services(db, hapi)
    fixed += await refresh_legacy_inline_libraries(db, hapi)
    return list(dict.fromkeys(fixed))  # a migrated row is materialised too; name it once


async def refresh_legacy_inline_libraries(db, hapi: HAPIFHIRClient) -> List[str]:
    """Re-inline every ACTIVE CQL-executed row whose Library still carries
    the pre-Dec-2026 `[Type] R where exists (R.code.coding ...)` form, which
    fetched the patient's whole resource type (seconds per retrieve, and
    silently truncated past 2,500 resources). The Library keeps its id and
    version: only the CQL content changes, and the CR cache flush that
    materialization already does makes the engine recompile it.
    Returns the service ids refreshed.
    """
    import base64

    from .cql_artifact_builder import LEGACY_INLINE_MARKER, inline_value_set_retrieves, rewrite_cql_library_directive
    from .hapi_admin import flush_cr_caches

    rows = (await db.execute(
        select(VisualServiceConfig).where(
            VisualServiceConfig.status == "ACTIVE",
            VisualServiceConfig.service_type.in_(sorted(CQL_EXECUTED_SERVICE_TYPES)),
        )
    )).scalars().all()
    done: List[str] = []
    for service in rows:
        if not service.cql_source or not service.library_canonical_url:
            continue
        library_id = service.library_canonical_url.rsplit("/", 1)[-1]
        try:
            library = await hapi.read("Library", library_id)
        except FHIRClientError as exc:
            if exc.status_code == 404:
                continue
            raise
        content = next((c for c in library.get("content", []) if c.get("contentType") == "text/cql"), None)
        if not content or not content.get("data"):
            continue
        current = base64.b64decode(content["data"]).decode("utf-8")
        if LEGACY_INLINE_MARKER not in current:
            continue
        try:
            fresh = await inline_value_set_retrieves(service.cql_source)
            fresh = rewrite_cql_library_directive(fresh, library.get("name") or library_id, new_version=library.get("version") or "0.0.1")
            content["data"] = base64.b64encode(fresh.encode("utf-8")).decode("ascii")
            await hapi.update("Library", library_id, library)
        except Exception as exc:  # noqa: BLE001 — one bad row must not stop the rest
            logger.error("Could not refresh Library/%s for %s: %s", library_id, service.service_id, exc)
            continue
        logger.info("Refreshed Library/%s for %s: valueset retrieves now carry their codes", library_id, service.service_id)
        done.append(service.service_id)
    if done:
        await flush_cr_caches()
    return done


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
