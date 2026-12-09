"""OMOP database: creation, CDM DDL, and the worker's own `sync` schema.

The CDM tables come from the official OHDSI DDL (ddl/, Apache-2.0, from
github.com/OHDSI/CommonDataModel, v5.4 PostgreSQL), applied unmodified with
`@cdmDatabaseSchema` set to `cdm`. Foreign-key constraints are not applied:
rows arrive incrementally and in no fixed order.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg

logger = logging.getLogger(__name__)

DDL_DIR = Path(__file__).parent / "ddl"
MICDM_DIR = Path(__file__).parent / "micdm"
CDM_SCHEMA = "cdm"
LOCK_KEY = 7411001  # pg advisory lock: one sync at a time

SYNC_DDL = """
CREATE SCHEMA IF NOT EXISTS sync;
CREATE SEQUENCE IF NOT EXISTS sync.omop_id_seq;
-- FHIR ids are strings, OMOP ids are integers: this is the crosswalk. `part`
-- separates several rows made from one resource (panel components).
CREATE TABLE IF NOT EXISTS sync.id_map (
    resource_type text NOT NULL,
    fhir_id       text NOT NULL,
    omop_table    text NOT NULL,
    part          text NOT NULL DEFAULT '',
    omop_id       integer NOT NULL,
    PRIMARY KEY (resource_type, fhir_id, omop_table, part)
);
CREATE INDEX IF NOT EXISTS id_map_by_omop ON sync.id_map (omop_table, omop_id);
CREATE TABLE IF NOT EXISTS sync.watermark (
    resource_type text PRIMARY KEY,
    last_updated  timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sync.run (
    run_id      bigserial PRIMARY KEY,
    kind        text NOT NULL,
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status      text NOT NULL DEFAULT 'running',
    counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
    error       text
);
CREATE TABLE IF NOT EXISTS sync.unmapped (
    system        text NOT NULL,
    code          text NOT NULL,
    resource_type text NOT NULL,
    display       text,
    occurrences   integer NOT NULL DEFAULT 0,
    last_seen     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (system, code, resource_type)
);
CREATE TABLE IF NOT EXISTS sync.meta (key text PRIMARY KEY, value text);
"""


def _with_database(url: str, name: str) -> str:
    parts = urlsplit(url)
    return urlunsplit(parts._replace(path=f"/{name}"))


async def ensure_database(url: str) -> None:
    """Create the target database if it is missing (needs CREATEDB)."""
    name = urlsplit(url).path.lstrip("/")
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
        raise ValueError(f"unsupported database name {name!r}")
    admin = await asyncpg.connect(_with_database(url, "postgres"))
    try:
        if not await admin.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", name):
            await admin.execute(f'CREATE DATABASE "{name}"')
            logger.info("created database %s", name)
    finally:
        await admin.close()


async def ensure_schema(conn: asyncpg.Connection) -> None:
    await conn.execute(SYNC_DDL)
    await conn.execute(f"CREATE SCHEMA IF NOT EXISTS {CDM_SCHEMA}")
    if await conn.fetchval("SELECT to_regclass('cdm.person')") is None:
        async with conn.transaction():
            await conn.execute((DDL_DIR / "OMOPCDM_postgresql_5.4_ddl.sql").read_text()
                               .replace("@cdmDatabaseSchema", CDM_SCHEMA))
            await conn.execute((DDL_DIR / "OMOPCDM_postgresql_5.4_primary_keys.sql").read_text()
                               .replace("@cdmDatabaseSchema", CDM_SCHEMA))
        logger.info("created OMOP CDM v5.4 tables in schema %s", CDM_SCHEMA)
    await conn.execute((MICDM_DIR / "micdm.sql").read_text())


async def ensure_dicom_concepts(conn: asyncpg.Connection) -> int:
    """Add the MI-CDM custom DICOM concepts when the vocabulary has none.

    Called after the vocabulary is loaded (a reload truncates `concept`).
    Skipped when any DICOM concept exists, so a bundle that brings its own
    DICOM vocabulary is left alone."""
    if await conn.fetchval("SELECT EXISTS (SELECT 1 FROM cdm.concept WHERE vocabulary_id = 'DICOM')"):
        return 0
    path = MICDM_DIR / "dicom_concepts.csv"
    with path.open(newline="", encoding="utf-8") as handle:
        header = handle.readline().strip().split(",")
    async with conn.transaction():
        await conn.execute(
            "INSERT INTO cdm.vocabulary (vocabulary_id, vocabulary_name, vocabulary_reference, "
            "vocabulary_version, vocabulary_concept_id) SELECT 'DICOM', "
            "'DICOM attributes and value sets (MI-CDM custom concepts)', "
            "'https://github.com/paulnagy/DICOM2OMOP', 'omop_table_staging_v5', 0 "
            "WHERE NOT EXISTS (SELECT 1 FROM cdm.vocabulary WHERE vocabulary_id = 'DICOM')")
        await conn.execute(
            "INSERT INTO cdm.concept_class (concept_class_id, concept_class_name, concept_class_concept_id) "
            "SELECT c, c, 0 FROM unnest(ARRAY['DICOM Attributes', 'DICOM Value Sets']) AS c "
            "WHERE NOT EXISTS (SELECT 1 FROM cdm.concept_class WHERE concept_class_id = c)")
        result = await conn.copy_to_table("concept", schema_name=CDM_SCHEMA, source=str(path),
                                          columns=header, format="csv", header=True)
    count = int(result.split()[-1])
    logger.info("loaded %s MI-CDM DICOM concepts", count)
    return count


async def ensure_indices(conn: asyncpg.Connection) -> None:
    """The official index set, applied once (after the vocabulary is loaded)."""
    if await get_meta(conn, "indices_applied"):
        return
    sql = (DDL_DIR / "OMOPCDM_postgresql_5.4_indices.sql").read_text().replace("@cdmDatabaseSchema", CDM_SCHEMA)
    # One transaction: a connection lost part-way leaves nothing behind, so
    # the next start simply does it again instead of failing on "already exists".
    async with conn.transaction():
        for statement in sql.split(";"):
            lines = [line for line in statement.splitlines() if line.strip() and not line.strip().startswith("--")]
            text = "\n".join(lines).strip()
            # CLUSTER rewrites each table; it is an optimisation, not needed here.
            if not text or text.upper().startswith("CLUSTER"):
                continue
            await conn.execute(text)
        await conn.execute(
            "CREATE INDEX IF NOT EXISTS concept_vocab_code ON cdm.concept (vocabulary_id, concept_code)")
        await set_meta(conn, "indices_applied", "1")
    logger.info("applied CDM indices")


async def get_meta(conn: asyncpg.Connection, key: str):
    return await conn.fetchval("SELECT value FROM sync.meta WHERE key = $1", key)


async def set_meta(conn: asyncpg.Connection, key: str, value: str) -> None:
    await conn.execute(
        "INSERT INTO sync.meta (key, value) VALUES ($1, $2) "
        "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", key, value)


READER_ROLE = "omop_reader"


async def ensure_reader(conn: asyncpg.Connection, password: str, guard_databases: tuple = ()) -> bool:
    """Create or refresh the read-only role when OMOP_READER_PASSWORD is set.

    What keeps the role read-only is the grants: SELECT on the two schemas
    and nothing else (`default_transaction_read_only` is a convenience the
    role could switch off). CONNECT is revoked from PUBLIC only on the
    databases named in `guard_databases` (this stack's own EHR database),
    never on every database of the server: on a shared server that would
    lock out other roles. Needs CREATEROLE; a server that refuses is logged
    and skipped, since the sync itself does not depend on it."""
    if not password:
        return False
    try:
        database = await conn.fetchval("SELECT current_database()")
        if not await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname = $1", READER_ROLE):
            await conn.execute(f"CREATE ROLE {READER_ROLE} LOGIN")
        await conn.execute(await conn.fetchval(
            "SELECT format('ALTER ROLE %I PASSWORD %L CONNECTION LIMIT 10', $1::text, $2::text)",
            READER_ROLE, password))
        await conn.execute(f"ALTER ROLE {READER_ROLE} SET default_transaction_read_only = on")
        await conn.execute(f"ALTER ROLE {READER_ROLE} SET statement_timeout = '5min'")
        for other in guard_databases:
            if other and other != database and await conn.fetchval(
                    "SELECT 1 FROM pg_database WHERE datname = $1", other):
                await conn.execute(await conn.fetchval(
                    "SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', $1::text)", other))
        await conn.execute(f'GRANT CONNECT ON DATABASE "{database}" TO {READER_ROLE}')
        for schema in (CDM_SCHEMA, "sync"):
            await conn.execute(f"GRANT USAGE ON SCHEMA {schema} TO {READER_ROLE}")
            await conn.execute(f"GRANT SELECT ON ALL TABLES IN SCHEMA {schema} TO {READER_ROLE}")
            await conn.execute(f"ALTER DEFAULT PRIVILEGES IN SCHEMA {schema} GRANT SELECT ON TABLES TO {READER_ROLE}")
        return True
    except asyncpg.PostgresError as exc:
        logger.warning("could not set up the read-only role %s: %s", READER_ROLE, exc)
        return False
