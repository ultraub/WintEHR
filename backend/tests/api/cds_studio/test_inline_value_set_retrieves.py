"""The ValueSet inliner hands the engine a concept retrieve, so HAPI filters by code.

Before Dec 2026 every `[Type: "VS"]` became `[Type] R where exists (...)`:
the patient's whole resource type was fetched and filtered in the engine,
which took seconds on big Synthea records and silently stopped at 2,500
resources (B21).
"""
import base64
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from api.cds_studio.cql_artifact_builder import LEGACY_INLINE_MARKER, inline_value_set_retrieves

CODES = {
    "http://h/ValueSet/bili": [("http://loinc.org", "1975-2", "Bilirubin total"), ("http://loinc.org", "14631-6", None)],
    "http://h/ValueSet/one": [("http://snomed.info/sct", "44054006", "Diabetes")],
    "http://h/ValueSet/acei": [("http://www.nlm.nih.gov/research/umls/rxnorm", "314076", "lisinopril")],
}


async def _resolve(url, base=None):
    return CODES[url]


def _inline(src):
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve):
        import asyncio
        return asyncio.get_event_loop().run_until_complete(inline_value_set_retrieves(src))


HEAD = "library X version '0.0.1'\nusing FHIR version '4.0.1'\ninclude FHIRHelpers version '4.0.1' called FHIRHelpers\n"


@pytest.mark.asyncio
async def test_a_valueset_retrieve_becomes_a_concept_retrieve_with_its_codes_declared():
    src = HEAD + "valueset \"Bili\": 'http://h/ValueSet/bili'\ncontext Patient\ndefine B: [Observation: \"Bili\"] O where O.status = 'final'\n"
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve):
        out = await inline_value_set_retrieves(src)
    assert 'codesystem "LOINC": \'http://loinc.org\'' in out
    assert 'code "Bili code 1": \'1975-2\' from "LOINC" display \'Bilirubin total\'' in out
    assert 'code "Bili code 2": \'14631-6\' from "LOINC"\n' in out
    assert 'concept "Bili codes": { "Bili code 1", "Bili code 2" }' in out
    assert 'define B: [Observation: "Bili codes"] O where O.status = \'final\'' in out
    assert LEGACY_INLINE_MARKER not in out
    # declarations sit between the valueset line and `context`
    assert out.index('valueset "Bili"') < out.index("codesystem") < out.index("concept") < out.index("context Patient")


@pytest.mark.asyncio
async def test_single_code_valueset_retrieves_by_the_code_and_a_declared_codesystem_is_reused():
    src = HEAD + "codesystem \"SCT\": 'http://snomed.info/sct'\nvalueset \"DM\": 'http://h/ValueSet/one'\ncontext Patient\ndefine D: [Condition: \"DM\"]\n"
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve):
        out = await inline_value_set_retrieves(src)
    assert out.count("codesystem ") == 1
    assert 'code "DM code": \'44054006\' from "SCT" display \'Diabetes\'' in out
    assert 'define D: [Condition: "DM code"]' in out and "concept " not in out


@pytest.mark.asyncio
async def test_medication_kinds_keep_the_membership_test_and_unresolved_valuesets_are_left_alone():
    src = HEAD + "valueset \"ACEi\": 'http://h/ValueSet/acei'\nvalueset \"Gone\": 'http://h/ValueSet/gone'\ncontext Patient\ndefine M: [MedicationRequest: \"ACEi\"]\ndefine G: [Condition: \"Gone\"]\n"
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve):
        out = await inline_value_set_retrieves(src)
    assert "define M: ([MedicationRequest] R where exists (R.medication.coding C where (C.system = 'http://www.nlm.nih.gov/research/umls/rxnorm' and C.code in {'314076'})))" in out
    assert 'define G: [Condition: "Gone"]' in out
    assert "code " not in out.split("context Patient")[0].replace("codesystem", "")  # no declarations for the where-form


@pytest.mark.asyncio
async def test_the_rewrite_is_idempotent():
    src = HEAD + "valueset \"Bili\": 'http://h/ValueSet/bili'\ncontext Patient\ndefine B: [Observation: \"Bili\"]\n"
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve):
        once = await inline_value_set_retrieves(src)
        twice = await inline_value_set_retrieves(once)
    assert once == twice


# ---- start-up refresh of Libraries that still carry the old form ----------

def _row(cql, url="http://h/Library/CritBilNeoV104"):
    return MagicMock(service_type="cql-based", service_id="crit-bil-neo", status="ACTIVE", cql_source=cql, library_canonical_url=url)


def _library(cql, name="CritBilNeoV104", version="1.0.4"):
    return {"resourceType": "Library", "id": name, "name": name, "version": version,
            "content": [{"contentType": "text/cql", "data": base64.b64encode(cql.encode()).decode()}]}


@pytest.mark.asyncio
async def test_refresh_rewrites_a_library_that_carries_the_legacy_form_and_keeps_its_name_and_version():
    from api.cds_studio.seed_reconcile import refresh_legacy_inline_libraries
    src = HEAD + "valueset \"Bili\": 'http://h/ValueSet/bili'\ncontext Patient\ndefine Applicability: exists [Observation: \"Bili\"]\n"
    legacy = src.replace('[Observation: "Bili"]', "([Observation] R where exists (R.code.coding C where (C.system = 'http://loinc.org' and C.code in {'1975-2', '14631-6'})))")
    result = MagicMock(); result.scalars.return_value.all.return_value = [_row(src)]
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock(); hapi.read = AsyncMock(return_value=_library(legacy.replace("library X", "library CritBilNeoV104").replace("'0.0.1'", "'1.0.4'", 1)))
    with patch("api.cds_studio.cql_artifact_builder._resolve_value_set_codes", side_effect=_resolve), \
         patch("api.cds_studio.seed_reconcile.flush_cr_caches", AsyncMock(), create=True), \
         patch("api.cds_studio.hapi_admin.flush_cr_caches", AsyncMock()) as flush:
        assert await refresh_legacy_inline_libraries(db, hapi) == ["crit-bil-neo"]
    rt, rid, body = hapi.update.await_args.args
    assert (rt, rid) == ("Library", "CritBilNeoV104")
    new_cql = base64.b64decode(body["content"][0]["data"]).decode()
    assert new_cql.startswith("library CritBilNeoV104 version '1.0.4'")
    assert '[Observation: "Bili codes"]' in new_cql and LEGACY_INLINE_MARKER not in new_cql
    flush.assert_awaited_once()


@pytest.mark.asyncio
async def test_refresh_leaves_a_library_without_the_legacy_form_alone():
    from api.cds_studio.seed_reconcile import refresh_legacy_inline_libraries
    src = HEAD + "context Patient\ndefine Applicability: true\n"
    result = MagicMock(); result.scalars.return_value.all.return_value = [_row(src)]
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock(); hapi.read = AsyncMock(return_value=_library(src))
    assert await refresh_legacy_inline_libraries(db, hapi) == []
    hapi.update.assert_not_awaited()
