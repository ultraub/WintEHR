"""OMOP standardized vocabularies: load an Athena bundle, look concepts up.

The bundle is the set of tab-separated files Athena (athena.ohdsi.org)
produces. Getting one needs an Athena account and a manual request, and some
vocabularies are licensed, so the files are never stored in this repository:
the deployment mounts a directory at OMOP_VOCAB_DIR.

TODO(omop-sync): automate fetching and refreshing the bundle.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, Optional, Tuple

import asyncpg

logger = logging.getLogger(__name__)

# file -> table, in load order. The first six are required.
VOCAB_FILES = [
    ("DOMAIN.csv", "domain"), ("VOCABULARY.csv", "vocabulary"),
    ("CONCEPT_CLASS.csv", "concept_class"), ("RELATIONSHIP.csv", "relationship"),
    ("CONCEPT.csv", "concept"), ("CONCEPT_RELATIONSHIP.csv", "concept_relationship"),
    ("CONCEPT_SYNONYM.csv", "concept_synonym"), ("CONCEPT_ANCESTOR.csv", "concept_ancestor"),
    ("DRUG_STRENGTH.csv", "drug_strength"),
]
REQUIRED = {name for name, _ in VOCAB_FILES[:6]}

# FHIR code system URI -> OMOP vocabulary_id
SYSTEM_TO_VOCABULARY = {
    "http://snomed.info/sct": "SNOMED",
    "http://loinc.org": "LOINC",
    "http://www.nlm.nih.gov/research/umls/rxnorm": "RxNorm",
    "http://hl7.org/fhir/sid/cvx": "CVX",
    "http://hl7.org/fhir/sid/icd-10-cm": "ICD10CM",
    "http://hl7.org/fhir/sid/icd-9-cm": "ICD9CM",
    "http://hl7.org/fhir/sid/ndc": "NDC",
    "http://www.ama-assn.org/go/cpt": "CPT4",
    "https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets": "HCPCS",
    "http://unitsofmeasure.org": "UCUM",
    "http://dicom.nema.org/resources/ontology/DCM": "DICOM",
    "http://dicom.nema.org/medical/dicom/current/output/chtml/part16/sect_CID_29.html": "DICOM",
}


async def is_loaded(conn: asyncpg.Connection) -> bool:
    return bool(await conn.fetchval("SELECT EXISTS (SELECT 1 FROM cdm.concept LIMIT 1)"))


async def load(conn: asyncpg.Connection, vocab_dir: str, force: bool = False) -> Dict[str, int]:
    directory = Path(vocab_dir)
    missing = sorted(name for name in REQUIRED if not (directory / name).is_file())
    if missing:
        raise FileNotFoundError(f"vocabulary files missing from {directory}: {', '.join(missing)}")
    if await is_loaded(conn) and not force:
        logger.info("vocabulary already loaded; use --force to reload")
        return {}
    counts: Dict[str, int] = {}
    # One transaction: a load that fails part-way leaves the previous
    # vocabulary in place instead of a half-filled concept table that
    # is_loaded() would accept.
    async with conn.transaction():
        for filename, table in VOCAB_FILES:
            path = directory / filename
            if not path.is_file():
                logger.info("optional vocabulary file %s not present, skipped", filename)
                continue
            with path.open("rb") as handle:
                header = handle.readline().decode("utf-8").strip().lower().split("\t")
            await conn.execute(f"TRUNCATE cdm.{table}")
            # Athena files are tab-separated with no quoting; \b never occurs.
            result = await conn.copy_to_table(
                table, schema_name="cdm", source=str(path), columns=header,
                format="csv", delimiter="\t", quote="\b", header=True)
            counts[table] = int(result.split()[-1])
            logger.info("loaded %s: %s rows", table, counts[table])
    await conn.execute("ANALYZE")
    return counts


@dataclass(frozen=True)
class Concept:
    """One code resolved against the vocabulary. concept_id 0 means unmapped."""
    concept_id: int = 0          # standard concept (after 'Maps to')
    source_concept_id: int = 0   # the concept for the code as written
    domain_id: Optional[str] = None
    source_value: Optional[str] = None
    system: Optional[str] = None
    display: Optional[str] = None


LOOKUP_SQL = """
SELECT c.vocabulary_id, c.concept_code, c.concept_id AS source_id,
       s.concept_id AS standard_id, s.domain_id
FROM cdm.concept c
LEFT JOIN LATERAL (
    SELECT t.concept_id, t.domain_id
    FROM (
        SELECT c.concept_id, c.domain_id, 0 AS rank WHERE c.standard_concept = 'S'
        UNION ALL
        SELECT s2.concept_id, s2.domain_id, 1
        FROM cdm.concept_relationship r
        JOIN cdm.concept s2 ON s2.concept_id = r.concept_id_2 AND s2.standard_concept = 'S'
        WHERE r.concept_id_1 = c.concept_id AND r.relationship_id = 'Maps to'
          AND r.invalid_reason IS NULL
    ) t ORDER BY t.rank, t.concept_id LIMIT 1
) s ON true
WHERE (c.vocabulary_id, c.concept_code) IN (SELECT * FROM unnest($1::text[], $2::text[]))
"""


class ConceptLookup:
    """Resolves (system, code) pairs, with a cache that lives for one run.

    A source code that maps to several standard concepts takes the
    lowest-numbered one; that choice is deterministic, not clinical.
    """

    def __init__(self, conn: asyncpg.Connection):
        self.conn = conn
        self._cache: Dict[Tuple[str, str], Tuple[int, int, Optional[str]]] = {}

    async def warm(self, pairs: Iterable[Tuple[str, str]]) -> None:
        wanted = {(SYSTEM_TO_VOCABULARY[s], c) for s, c in pairs
                  if s in SYSTEM_TO_VOCABULARY and c} - set(self._cache)
        if not wanted:
            return
        vocabularies, codes = zip(*sorted(wanted), strict=True)
        for row in await self.conn.fetch(LOOKUP_SQL, list(vocabularies), list(codes)):
            self._cache[(row["vocabulary_id"], row["concept_code"])] = (
                row["standard_id"] or 0, row["source_id"], row["domain_id"])
        for key in wanted:
            self._cache.setdefault(key, (0, 0, None))

    def get(self, system: Optional[str], code: Optional[str], display: Optional[str] = None) -> Concept:
        vocabulary = SYSTEM_TO_VOCABULARY.get(system or "")
        standard, source, domain = self._cache.get((vocabulary, code), (0, 0, None)) if vocabulary else (0, 0, None)
        return Concept(standard, source, domain, code, system, display)
