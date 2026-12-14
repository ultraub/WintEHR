"""rule-based services: the document in `conditions` compiles to `cql_source`
on create and update, and executes through the CQL bridge like cql-based."""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from api.cds_studio.seed_reconcile import reconcile_visual_services
from api.cds_studio.visual_builder_service import VisualBuilderService, compile_rule_document
from api.cds_studio.visual_service_config import (
    VisualServiceConfigCreate, VisualServiceConfigUpdate, is_cql_service_type, is_rule_service_type, runs_on_cql,
)

RULE = {
    "rule_version": 2,
    "sets": {"ACEi": {"kind": "MedicationRequest", "codes": {"codes": [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "29046", "display": "lisinopril"}]}, "status": ["active"]},
             "Potassium": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "2823-3", "display": "Potassium"}]}, "window": {"last": 6, "unit": "months"}}},
    "named": {"Latest K": {"select": "latest", "of": "Potassium"}},
    "when": {"all": [{"exists": "ACEi"}, {"not": {"exists": "Potassium"}}]},
}
CARD = {"summary": "Potassium not checked in 6 months", "detail": "On an ACE inhibitor; last K {Latest K.value} on {Latest K.date}.", "indicator": "warning", "source": {"label": "x"}}
ARTIFACTS = MagicMock(library_canonical_url="http://h/Library/DraftX", plan_definition_canonical_url="http://h/PlanDefinition/x")


def _db():
    result = MagicMock(); result.all.return_value = []; result.scalar_one_or_none.return_value = None
    db = AsyncMock(); db.execute = AsyncMock(return_value=result); db.add = MagicMock()
    return db


def test_type_predicates():
    assert runs_on_cql("rule-based") and runs_on_cql("cql-based") and not runs_on_cql("condition-based")
    assert is_rule_service_type("rule-based") and not is_rule_service_type("cql-based")
    assert is_cql_service_type("cql-based") and not is_cql_service_type("rule-based")


def test_compile_rule_document_mirrors_the_card_and_names_bad_blocks():
    rule, cql = compile_rule_document(RULE, CARD, service_id="k-check", hook_type="patient-view")
    assert rule["card"]["summary"] == CARD["summary"] and rule["card"]["indicator"] == "warning"
    assert "library KCheck version" in cql
    assert "define CardDetail: 'On an ACE inhibitor; last K ' + Coalesce(ToString(\"Latest K Value\".value), '?')" in cql
    with pytest.raises(HTTPException) as exc:
        compile_rule_document({**RULE, "when": {"exists": "Nope"}}, CARD, service_id="x", hook_type="patient-view")
    assert exc.value.status_code == 400 and "unknown set" in exc.value.detail
    with pytest.raises(HTTPException) as exc:
        compile_rule_document([{"type": "group"}], CARD, service_id="x", hook_type="patient-view")
    assert exc.value.status_code == 400 and "rule_version 2" in exc.value.detail


@pytest.mark.asyncio
async def test_create_rule_service_compiles_and_materializes():
    db = _db()
    svc = VisualBuilderService(db=db, hapi_client=AsyncMock())
    config = VisualServiceConfigCreate(service_id="k-check", name="K check", service_type="rule-based", hook_type="patient-view",
                                       conditions=RULE, card={**CARD}, display_config={"presentationMode": "popup"})
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)) as mat:
        row = await svc.create_visual_service(config=config, current_user=MagicMock())
    assert row.service_type == "rule-based"
    assert row.conditions["rule_version"] == 2 and row.conditions["card"]["summary"] == CARD["summary"]
    assert row.cql_source.startswith("library KCheck")
    assert mat.await_args.kwargs["cql_source"] == row.cql_source
    assert row.library_canonical_url == ARTIFACTS.library_canonical_url


@pytest.mark.asyncio
async def test_create_rule_service_rejects_a_bad_document_before_hapi():
    svc = VisualBuilderService(db=_db(), hapi_client=AsyncMock())
    config = VisualServiceConfigCreate(service_id="bad", name="bad", service_type="rule-based", hook_type="patient-view",
                                       conditions={**RULE, "named": {"Peak": {"select": "max", "of": "ACEi"}}}, card={**CARD}, display_config={"presentationMode": "popup"})
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock()) as mat:
        with pytest.raises(HTTPException) as exc:
            await svc.create_visual_service(config=config, current_user=MagicMock())
    assert exc.value.status_code == 400 and "Observation set" in exc.value.detail
    mat.assert_not_awaited()


@pytest.mark.asyncio
async def test_update_recompiles_on_rule_or_card_change():
    existing = MagicMock(service_id="k-check", service_type="rule-based", name="K", description=None, hook_type="patient-view",
                         conditions=dict(RULE), card_config=dict(CARD), prefetch_config=None, cql_source="old", id=7,
                         library_canonical_url="http://h/Library/Old", plan_definition_canonical_url=None)
    result = MagicMock(); result.scalar_one_or_none.return_value = existing; result.all.return_value = []
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    svc = VisualBuilderService(db=db, hapi_client=AsyncMock())
    svc._delete_superseded_library = AsyncMock()
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)) as mat:
        await svc.update_visual_service(service_id="k-check", update=VisualServiceConfigUpdate(card={**CARD, "summary": "New summary"}), current_user=MagicMock())
    assert "define CardSummary: 'New summary'" in existing.cql_source
    assert mat.await_count == 1
    new_rule = {**RULE, "when": {"exists": "ACEi"}}
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)):
        await svc.update_visual_service(service_id="k-check", update=VisualServiceConfigUpdate(conditions=new_rule), current_user=MagicMock())
    assert 'define Applicability: exists "ACEi"' in existing.cql_source
    with pytest.raises(HTTPException) as exc:
        await svc.update_visual_service(service_id="k-check", update=VisualServiceConfigUpdate(cql_source="library X"), current_user=MagicMock())
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_seed_reconcile_leaves_rule_rows_to_their_own_plan_definition():
    row = MagicMock(service_type="rule-based", service_id="k-check", conditions=RULE, status="ACTIVE")
    result = MagicMock(); result.scalars.return_value.all.return_value = [row]
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock()
    assert await reconcile_visual_services(db, hapi) == []
    hapi.read.assert_not_awaited(); hapi.update.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_inlines_a_studio_valueset_for_medication_sets():
    rule = {**RULE, "sets": {**RULE["sets"], "ACEi": {"kind": "MedicationRequest", "codes": {"valueset": "http://h/ValueSet/acei"}, "status": ["active"]}}}
    rows = MagicMock(); rows.all.return_value = [("http://h/ValueSet/acei", [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "314076", "display": "lisinopril 10 MG Oral Tablet"}])]
    rows.scalar_one_or_none.return_value = None
    db = AsyncMock(); db.execute = AsyncMock(return_value=rows); db.add = MagicMock()
    svc = VisualBuilderService(db=db, hapi_client=AsyncMock())
    config = VisualServiceConfigCreate(service_id="k-vs", name="K vs", service_type="rule-based", hook_type="patient-view",
                                       conditions=rule, card={**CARD}, display_config={"presentationMode": "popup"})
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)):
        row = await svc.create_visual_service(config=config, current_user=MagicMock())
    assert 'define "ACEi": [MedicationRequest] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "ACEi code" and X.status in { \'active\' }' in row.cql_source
    assert "valueset " not in row.cql_source
    assert row.conditions["sets"]["ACEi"]["codes"] == {"valueset": "http://h/ValueSet/acei"}  # the document keeps the reference
