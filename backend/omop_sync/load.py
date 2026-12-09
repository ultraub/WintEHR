"""Writing rows: id allocation, upserts, and removal of rows that no longer apply."""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Dict, Iterable, List, Sequence, Set, Tuple

import asyncpg

from .transform import Ref, Row

# Tables whose primary key is not `<table>_id`.
PRIMARY_KEY = {"person": "person_id", "provider": "provider_id", "care_site": "care_site_id",
               "death": "person_id"}
EVENT_TABLES = ["condition_occurrence", "procedure_occurrence", "measurement", "observation",
                "drug_exposure", "device_exposure", "visit_occurrence"]

RESOLVE_SQL = """
WITH input AS (
    SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS t(rt, fid, tbl, part)
), created AS (
    INSERT INTO sync.id_map (resource_type, fhir_id, omop_table, part, omop_id)
    SELECT rt, fid, tbl, part, nextval('sync.omop_id_seq') FROM input
    ON CONFLICT DO NOTHING
    RETURNING resource_type, fhir_id, omop_table, part, omop_id
)
SELECT * FROM created
UNION ALL
SELECT m.resource_type, m.fhir_id, m.omop_table, m.part, m.omop_id
FROM sync.id_map m JOIN input i
  ON m.resource_type = i.rt AND m.fhir_id = i.fid AND m.omop_table = i.tbl AND m.part = i.part
"""


def pk_of(table: str) -> str:
    return PRIMARY_KEY.get(table, f"{table}_id")


def _id_key(ref: Ref) -> Tuple[str, str, str, str]:
    # A death row shares its person's id; it has no id of its own.
    table = "person" if ref.table == "death" else ref.table
    return (ref.resource_type, ref.fhir_id, table, ref.part)


async def resolve(conn: asyncpg.Connection, refs: Iterable[Ref]) -> Dict[Tuple[str, str, str, str], int]:
    keys = sorted({_id_key(r) for r in refs})
    if not keys:
        return {}
    columns = [list(c) for c in zip(*keys, strict=True)]
    rows = await conn.fetch(RESOLVE_SQL, *columns)
    return {(r["resource_type"], r["fhir_id"], r["omop_table"], r["part"]): r["omop_id"] for r in rows}


async def write(conn: asyncpg.Connection, rows: Sequence[Row],
                processed: Iterable[Tuple[str, str]]) -> Dict[str, int]:
    """Upsert `rows`, then drop anything earlier runs made from the `processed`
    resources that this run did not make again (a code that changed domain, a
    component that went away, a resource now entered-in-error)."""
    refs: List[Ref] = [row.key for row in rows]
    refs += [v for row in rows for v in row.values.values() if isinstance(v, Ref)]
    ids = await resolve(conn, refs)

    by_table: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for row in rows:
        values = {k: (ids[_id_key(v)] if isinstance(v, Ref) else v) for k, v in row.values.items()}
        values[pk_of(row.table)] = ids[_id_key(row.key)]
        by_table[row.table].append(values)

    written: Dict[str, int] = {}
    for table, items in by_table.items():
        pk = pk_of(table)
        columns = sorted({c for item in items for c in item})
        unique = {item[pk]: item for item in items}  # one statement cannot touch a row twice
        placeholders = ", ".join(f"${i + 1}" for i in range(len(columns)))
        updates = ", ".join(f"{c} = EXCLUDED.{c}" for c in columns if c != pk)
        if table == "death":  # no primary key in the CDM
            await conn.execute("DELETE FROM cdm.death WHERE person_id = ANY($1::int[])", list(unique))
            sql = f"INSERT INTO cdm.death ({', '.join(columns)}) VALUES ({placeholders})"
        else:
            sql = (f"INSERT INTO cdm.{table} ({', '.join(columns)}) VALUES ({placeholders}) "
                   f"ON CONFLICT ({pk}) DO UPDATE SET {updates}")
        await conn.executemany(sql, [[item.get(c) for c in columns] for item in unique.values()])
        written[table] = len(unique)

    kept = {(r.key.resource_type, r.key.fhir_id, r.key.table, r.key.part) for r in rows}
    removed = await _remove_stale(conn, list(processed), kept)
    if removed:
        written["removed"] = removed
    return written


async def _remove_stale(conn: asyncpg.Connection, processed: List[Tuple[str, str]],
                        kept: Set[Tuple[str, str, str, str]]) -> int:
    if not processed:
        return 0
    types, fhir_ids = [list(c) for c in zip(*processed, strict=True)]
    existing = await conn.fetch(
        "SELECT m.resource_type, m.fhir_id, m.omop_table, m.part, m.omop_id FROM sync.id_map m "
        "JOIN unnest($1::text[], $2::text[]) AS i(rt, fid) ON m.resource_type = i.rt AND m.fhir_id = i.fid",
        types, fhir_ids)
    # A person's id outlives a death row; death is handled by key, not by id_map.
    stale = [r for r in existing
             if (r["resource_type"], r["fhir_id"], r["omop_table"], r["part"]) not in kept]
    died = {(k[0], k[1]) for k in kept if k[2] == "death"}
    patients = [fid for rt, fid in processed if rt == "Patient" and (rt, fid) not in died]
    if patients:
        await conn.execute(
            "DELETE FROM cdm.death WHERE person_id IN (SELECT omop_id FROM sync.id_map "
            "WHERE resource_type = 'Patient' AND omop_table = 'person' AND fhir_id = ANY($1::text[]))", patients)
    return await delete_mapped(conn, stale)


async def delete_mapped(conn: asyncpg.Connection, mappings: Sequence[Any]) -> int:
    """Delete CDM rows and their id_map entries. Never removes a person or a
    provider that other rows may still point at unless its resource is gone."""
    by_table: Dict[str, List[int]] = defaultdict(list)
    for m in mappings:
        by_table[m["omop_table"]].append(m["omop_id"])
    total = 0
    for table, omop_ids in by_table.items():
        await conn.execute(f"DELETE FROM cdm.{table} WHERE {pk_of(table)} = ANY($1::int[])", omop_ids)
        if table == "person":
            await conn.execute("DELETE FROM cdm.death WHERE person_id = ANY($1::int[])", omop_ids)
        await conn.execute("DELETE FROM sync.id_map WHERE omop_table = $1 AND omop_id = ANY($2::int[])",
                           table, omop_ids)
        total += len(omop_ids)
    return total


LINK_IMAGING_SQL = """
WITH own AS (
    SELECT p.* FROM cdm.procedure_occurrence p
    JOIN sync.id_map m ON m.omop_table = 'procedure_occurrence' AND m.omop_id = p.procedure_occurrence_id
    WHERE m.resource_type = 'ImagingStudy'
), matched AS (
    SELECT own.procedure_occurrence_id AS own_id, (
        SELECT p2.procedure_occurrence_id
        FROM cdm.procedure_occurrence p2
        JOIN sync.id_map m2 ON m2.omop_table = 'procedure_occurrence'
             AND m2.omop_id = p2.procedure_occurrence_id AND m2.resource_type = 'Procedure'
        WHERE p2.person_id = own.person_id
          AND p2.visit_occurrence_id IS NOT DISTINCT FROM own.visit_occurrence_id
          AND p2.procedure_source_value = own.procedure_source_value
          AND p2.procedure_date = own.procedure_date
        ORDER BY abs(extract(epoch FROM (p2.procedure_datetime - own.procedure_datetime))),
                 p2.procedure_occurrence_id
        LIMIT 1) AS existing_id
    FROM own
), repointed AS (
    UPDATE cdm.image_occurrence i SET procedure_occurrence_id = matched.existing_id
    FROM matched WHERE i.procedure_occurrence_id = matched.own_id AND matched.existing_id IS NOT NULL
    RETURNING matched.own_id
)
DELETE FROM cdm.procedure_occurrence WHERE procedure_occurrence_id IN (SELECT own_id FROM repointed)
"""


async def link_imaging_procedures(conn: asyncpg.Connection) -> Dict[str, int]:
    """Point image rows at the procedure that came from the FHIR Procedure for
    the same patient, visit, code and day, and drop the study's own duplicate.
    A study with no such Procedure keeps the procedure row made from it."""
    async with conn.transaction():
        result = await conn.execute(LINK_IMAGING_SQL)
    own = await conn.fetchval(
        "SELECT count(DISTINCT i.procedure_occurrence_id) FROM cdm.image_occurrence i JOIN sync.id_map m "
        "ON m.omop_table = 'procedure_occurrence' AND m.omop_id = i.procedure_occurrence_id "
        "WHERE m.resource_type = 'ImagingStudy'")
    return {"linked_to_existing_procedure": int(result.split()[-1]), "kept_own_procedure": own}


OBSERVATION_PERIOD_SQL = """
TRUNCATE cdm.observation_period;
INSERT INTO cdm.observation_period
    (observation_period_id, person_id, observation_period_start_date,
     observation_period_end_date, period_type_concept_id)
SELECT person_id, person_id, min(start_date), max(end_date), 32817
FROM (
    SELECT person_id, visit_start_date AS start_date, visit_end_date AS end_date FROM cdm.visit_occurrence
    UNION ALL SELECT person_id, condition_start_date, coalesce(condition_end_date, condition_start_date) FROM cdm.condition_occurrence
    UNION ALL SELECT person_id, drug_exposure_start_date, drug_exposure_end_date FROM cdm.drug_exposure
    UNION ALL SELECT person_id, procedure_date, procedure_date FROM cdm.procedure_occurrence
    UNION ALL SELECT person_id, measurement_date, measurement_date FROM cdm.measurement
    UNION ALL SELECT person_id, observation_date, observation_date FROM cdm.observation
) events
WHERE person_id IN (SELECT person_id FROM cdm.person)
GROUP BY person_id;
"""


async def rebuild_observation_periods(conn: asyncpg.Connection) -> int:
    """One period per person, from first to last recorded event."""
    async with conn.transaction():
        await conn.execute(OBSERVATION_PERIOD_SQL)
    return await conn.fetchval("SELECT count(*) FROM cdm.observation_period")
