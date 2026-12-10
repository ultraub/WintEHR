"""The sync worker: `python -m omop_sync <command>`.

    init         create the database, the CDM tables and the sync schema
    load-vocab   load an Athena bundle from OMOP_VOCAB_DIR  [--force]
    sync         one incremental pass                       [--full] [--types A,B]
    reconcile    remove rows whose FHIR resource was deleted
    status       print row counts and the last runs
    run          loop: sync every interval, reconcile once a night
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import asyncpg
import httpx

from . import db, fhir, load, vocab
from .config import Config
from .transform import PRESET_CODES, TRANSFORMS, Context, codings_in

logger = logging.getLogger("omop_sync")

CDM_TABLES = ["person", "death", "provider", "care_site", "visit_occurrence", "condition_occurrence",
              "drug_exposure", "procedure_occurrence", "measurement", "observation",
              "device_exposure", "observation_period", "image_occurrence", "image_feature"]
# Concept ids the transforms hard-code, checked against the loaded vocabulary.
EXPECTED_CONCEPTS = {
    32817: "EHR", 32838: "EHR prescription", 32818: "EHR administration record",
    8507: "MALE", 8532: "FEMALE", 9201: "Inpatient Visit", 9202: "Outpatient Visit",
    9203: "Emergency Room Visit", 8527: "White", 8516: "Black or African American",
    8515: "Asian", 8657: "American Indian or Alaska Native",
    8557: "Native Hawaiian or Other Pacific Islander",
    38003563: "Hispanic or Latino", 38003564: "Not Hispanic or Latino",
}


async def connect(cfg: Config) -> asyncpg.Connection:
    await db.ensure_database(cfg.database_url)
    conn = await asyncpg.connect(cfg.database_url)
    await db.ensure_schema(conn)
    await db.ensure_reader(conn, cfg.reader_password, cfg.guard_databases)
    return conn


async def check_concepts(conn: asyncpg.Connection) -> List[str]:
    rows = await conn.fetch("SELECT concept_id, concept_name FROM cdm.concept WHERE concept_id = ANY($1::int[])",
                            list(EXPECTED_CONCEPTS))
    found = {r["concept_id"]: r["concept_name"] for r in rows}
    return [f"concept {cid}: expected {name!r}, vocabulary has {found.get(cid)!r}"
            for cid, name in EXPECTED_CONCEPTS.items() if (found.get(cid) or "").lower() != name.lower()]


class Run:
    """One row in sync.run, updated as the pass progresses."""

    def __init__(self, conn: asyncpg.Connection, kind: str):
        self.conn, self.kind, self.counts, self.run_id = conn, kind, {}, None

    async def __aenter__(self) -> "Run":
        self.run_id = await self.conn.fetchval("INSERT INTO sync.run (kind) VALUES ($1) RETURNING run_id", self.kind)
        return self

    async def save(self) -> None:
        await self.conn.execute("UPDATE sync.run SET counts = $2::jsonb WHERE run_id = $1",
                                self.run_id, json.dumps(self.counts))

    async def __aexit__(self, exc_type, exc, tb) -> bool:
        status = "failed" if exc else "succeeded"
        try:
            await self.conn.execute(
                "UPDATE sync.run SET finished_at = now(), status = $2, counts = $3::jsonb, error = $4 WHERE run_id = $1",
                self.run_id, status, json.dumps(self.counts), repr(exc)[:2000] if exc else None)
        except Exception:  # noqa: BLE001 — the connection may be the thing that failed
            logger.exception("could not record the end of run %s (%s)", self.run_id, status)
        return False


async def sync_once(cfg: Config, conn: asyncpg.Connection, full: bool = False,
                    types: Optional[List[str]] = None) -> Dict[str, Any]:
    if not await vocab.is_loaded(conn):
        raise RuntimeError("the vocabulary is not loaded; run `python -m omop_sync load-vocab` first")
    lookup = vocab.ConceptLookup(conn)
    await lookup.warm(PRESET_CODES)
    async with httpx.AsyncClient(timeout=cfg.hapi_timeout) as http, Run(conn, "full" if full else "incremental") as run:
        medications: Dict[str, Dict[str, Any]] = {}
        async for batch in fhir.pages(http, cfg.hapi_url, "Medication", {}, cfg.page_size):
            medications.update({m["id"]: m for m in batch})
            await lookup.warm(pair for m in batch for pair in codings_in(m))
        endpoints: Dict[str, Dict[str, Any]] = {}
        async for batch in fhir.pages(http, cfg.hapi_url, "Endpoint", {}, cfg.page_size):
            endpoints.update({e["id"]: e for e in batch})
        ctx = Context(lookup.get, medications, endpoints, cfg.wado_base_url)

        for resource_type in types or list(TRANSFORMS):
            transform = TRANSFORMS[resource_type]
            since = None if full else await conn.fetchval(
                "SELECT last_updated FROM sync.watermark WHERE resource_type = $1", resource_type)
            started = datetime.now(timezone.utc)
            stats = {"read": 0}
            async for batch in fhir.pages(http, cfg.hapi_url, resource_type, fhir.changed_since(since), cfg.page_size):
                await lookup.warm(pair for r in batch for pair in codings_in(r))
                rows = [row for resource in batch for row in transform(resource, ctx)]
                async with conn.transaction():
                    written = await load.write(conn, rows, [(resource_type, r["id"]) for r in batch])
                stats["read"] += len(batch)
                for table, n in written.items():
                    stats[table] = stats.get(table, 0) + n
            if since is None:
                # A full pass must have read everything HAPI holds. Fewer means
                # paging stopped early: fail loudly rather than record a
                # watermark that would hide the gap from every later pass.
                stats["in_hapi"] = await fhir.count(http, cfg.hapi_url, resource_type)
                if stats["in_hapi"] is not None and stats["read"] < stats["in_hapi"]:
                    run.counts[resource_type] = stats
                    raise RuntimeError(
                        f"{resource_type}: read {stats['read']} of {stats['in_hapi']} resources in HAPI")
            # The pass started before any page was read, so anything changed
            # during it is picked up again next time (writes are idempotent).
            await conn.execute(
                "INSERT INTO sync.watermark (resource_type, last_updated) VALUES ($1, $2) "
                "ON CONFLICT (resource_type) DO UPDATE SET last_updated = EXCLUDED.last_updated",
                resource_type, started - timedelta(minutes=5))
            if resource_type == "ImagingStudy":
                stats.update(await load.link_imaging_procedures(conn))
            run.counts[resource_type] = stats
            await run.save()
            logger.info("%s: %s", resource_type, stats)

        run.counts["observation_period"] = await load.rebuild_observation_periods(conn)
        run.counts["skipped"] = ctx.skipped
        run.counts["unmapped_codes"] = len(ctx.unmapped)
        if ctx.unmapped:
            await conn.executemany(
                "INSERT INTO sync.unmapped (system, code, resource_type, display, occurrences) VALUES ($1,$2,$3,$4,$5) "
                "ON CONFLICT (system, code, resource_type) DO UPDATE SET display = EXCLUDED.display, "
                "occurrences = EXCLUDED.occurrences, last_seen = now()",
                [(s, c, rt, d, n) for (s, c, rt), (d, n) in ctx.unmapped.items()])
        return run.counts


async def reconcile(cfg: Config, conn: asyncpg.Connection) -> Dict[str, int]:
    """Remove rows whose FHIR resource no longer exists in HAPI."""
    removed: Dict[str, int] = {}
    async with httpx.AsyncClient(timeout=cfg.hapi_timeout) as http, Run(conn, "reconcile") as run:
        for resource_type in TRANSFORMS:
            live = await fhir.all_ids(http, cfg.hapi_url, resource_type)
            expected = await fhir.count(http, cfg.hapi_url, resource_type)
            if expected is not None and len(live) < expected:
                raise RuntimeError(
                    f"{resource_type}: listed {len(live)} ids but HAPI reports {expected}; "
                    "refusing to delete on an incomplete listing")
            known = await conn.fetch(
                "SELECT resource_type, fhir_id, omop_table, part, omop_id FROM sync.id_map WHERE resource_type = $1",
                resource_type)
            gone = [m for m in known if m["fhir_id"] not in live]
            if gone:
                async with conn.transaction():
                    removed[resource_type] = await load.delete_mapped(conn, gone)
        run.counts = {"removed": removed}
        if removed:
            await load.rebuild_observation_periods(conn)
    logger.info("reconcile removed: %s", removed or "nothing")
    return removed


async def status(conn: asyncpg.Connection) -> Dict[str, Any]:
    tables = {t: await conn.fetchval(f"SELECT count(*) FROM cdm.{t}") for t in CDM_TABLES}
    runs = await conn.fetch("SELECT run_id, kind, started_at, finished_at, status, error FROM sync.run "
                            "ORDER BY run_id DESC LIMIT 5")
    return {"vocabulary_loaded": await vocab.is_loaded(conn), "tables": tables,
            "unmapped_codes": await conn.fetchval("SELECT count(*) FROM sync.unmapped"),
            "runs": [dict(r) for r in runs]}


async def locked(conn: asyncpg.Connection, coro_factory):
    """Run under the advisory lock so two workers never sync at once."""
    if not await conn.fetchval("SELECT pg_try_advisory_lock($1)", db.LOCK_KEY):
        logger.warning("another sync holds the lock; skipping this pass")
        return None
    try:
        return await coro_factory()
    finally:
        await conn.execute("SELECT pg_advisory_unlock($1)", db.LOCK_KEY)


async def prepare(conn: asyncpg.Connection) -> None:
    """One-time schema work that must not race another worker."""
    await db.ensure_indices(conn)
    await db.ensure_dicom_concepts(conn)


async def run_forever(cfg: Config) -> None:
    last_reconcile = None
    checked_concepts = False
    while True:
        try:
            conn = await connect(cfg)
            try:
                if not await vocab.is_loaded(conn):
                    logger.warning("vocabulary not loaded (OMOP_VOCAB_DIR=%s); waiting. "
                                   "Run `python -m omop_sync load-vocab`.", cfg.vocab_dir)
                else:
                    await locked(conn, lambda c=conn: prepare(c))
                    if not checked_concepts:
                        for problem in await check_concepts(conn):
                            logger.warning("vocabulary mismatch: %s", problem)
                        checked_concepts = True
                    await locked(conn, lambda c=conn: sync_once(cfg, c))
                    now = datetime.now(timezone.utc)
                    # Due when the hour has been reached today and not yet run;
                    # a sync that overruns the hour still gets its reconcile.
                    if now.hour >= cfg.reconcile_hour_utc and last_reconcile != now.date():
                        await locked(conn, lambda c=conn: reconcile(cfg, c))
                        last_reconcile = now.date()
            finally:
                await conn.close()
        except Exception:  # noqa: BLE001 — the loop must survive HAPI or Postgres restarts
            logger.exception("sync pass failed; will retry next interval")
        await asyncio.sleep(cfg.interval_seconds)


async def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m omop_sync", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["init", "load-vocab", "sync", "reconcile", "status", "run"])
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--types", default=None)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    cfg = Config.from_env()

    if args.command == "run":
        await run_forever(cfg)
        return 0
    conn = await connect(cfg)
    try:
        if args.command == "init":
            print("database and schemas ready")
        elif args.command == "load-vocab":
            async def load_all():
                counts = await vocab.load(conn, cfg.vocab_dir, force=args.force)
                await prepare(conn)
                return counts
            print(json.dumps(await locked(conn, load_all)))
            for problem in await check_concepts(conn):
                print("WARNING", problem)
        elif args.command == "sync":
            await locked(conn, lambda: prepare(conn))
            types = [t.strip() for t in args.types.split(",")] if args.types else None
            unknown = [t for t in types or [] if t not in TRANSFORMS]
            if unknown:
                parser.error(f"unknown resource types: {unknown}")
            print(json.dumps(await locked(conn, lambda: sync_once(cfg, conn, full=args.full, types=types)), default=str))
        elif args.command == "reconcile":
            print(json.dumps(await locked(conn, lambda: reconcile(cfg, conn))))
        elif args.command == "status":
            print(json.dumps(await status(conn), default=str, indent=2))
    finally:
        await conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
