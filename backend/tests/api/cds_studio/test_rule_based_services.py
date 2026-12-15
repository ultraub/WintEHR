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
    assert 'define "Check 1": exists "ACEi"' in existing.cql_source and 'define Applicability: "Check 1"' in existing.cql_source
    with pytest.raises(HTTPException) as exc:
        await svc.update_visual_service(service_id="k-check", update=VisualServiceConfigUpdate(cql_source="library X"), current_user=MagicMock())
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_seed_reconcile_leaves_a_materialised_rule_row_alone():
    row = MagicMock(service_type="rule-based", service_id="k-check", conditions=RULE, status="ACTIVE",
                    library_canonical_url="http://h/Library/KCheckV101", plan_definition_canonical_url="http://h/PlanDefinition/k-check")
    result = MagicMock(); result.scalars.return_value.all.return_value = [row]
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock()
    hapi.read = AsyncMock(side_effect=lambda rt, rid: {"resourceType": rt, "id": rid, "content": [{"contentType": "text/cql", "data": "bGlicmFyeSBY"}]})
    assert await reconcile_visual_services(db, hapi) == []
    hapi.read.assert_any_await("PlanDefinition", "k-check")
    hapi.update.assert_not_awaited(); db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_seed_reconcile_materialises_a_seeded_rule_row_without_a_library():
    from api.cds_studio.seed_reconcile import materialize_rule_services
    row = MagicMock(service_type="rule-based", service_id="k-check", name="K", description=None, hook_type="patient-view",
                    conditions=dict(RULE), card_config=dict(CARD), prefetch_config=None, id=3, version=1, status="ACTIVE",
                    cql_source=None, library_canonical_url=None, plan_definition_canonical_url=None)
    result = MagicMock(); result.scalars.return_value.all.return_value = [row]; result.all.return_value = []
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock()
    with patch("api.cds_studio.cql_artifact_builder.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)) as mat:
        assert await materialize_rule_services(db, hapi) == ["k-check"]
    assert row.cql_source.startswith("library KCheck") and row.library_canonical_url == ARTIFACTS.library_canonical_url
    assert mat.await_args.kwargs["stable"] is True and mat.await_args.kwargs["library_version"] == "1.0.1"
    db.commit.assert_awaited(); hapi.delete.assert_awaited_with("PlanDefinition", "vb-k-check")


@pytest.mark.asyncio
async def test_seed_reconcile_migrates_a_condition_tree_row_to_a_rule_document():
    from api.cds_studio.seed_reconcile import migrate_legacy_condition_trees
    tree = [{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": None},
        {"type": "condition", "dataSource": "medications", "operator": "exists", "value": None, "catalogSelection": None}]}]
    row = MagicMock(service_type="condition-based", service_id="elderly", hook_type="patient-view", conditions=tree, card_config={"summary": "Review", "indicator": "info"},
                    library_canonical_url="http://h/Library/x", plan_definition_canonical_url="http://h/PlanDefinition/vb-elderly")
    bad = MagicMock(service_type="condition-based", service_id="legacy", conditions=[{"field": "x"}], card_config={}, status="ACTIVE")
    result = MagicMock(); result.scalars.return_value.all.return_value = [row, bad]; result.all.return_value = []
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    hapi = AsyncMock()
    assert await migrate_legacy_condition_trees(db, hapi) == ["elderly"]
    assert row.service_type == "rule-based" and row.conditions["rule_version"] == 2
    assert 'define "Check 1": AgeInYears() >= 65' in row.cql_source
    assert row.library_canonical_url is None and row.plan_definition_canonical_url is None
    assert bad.service_type == "condition-based" and bad.status == "INACTIVE"
    hapi.delete.assert_awaited_once_with("PlanDefinition", "vb-legacy")
    db.commit.assert_awaited()


# ---- explain, cohort, deploy smoke test ---------------------------------------

from api.cds_hooks.cql_bridge import EvaluateResult, parse_evaluate_response, summarize_resource


def test_parse_evaluate_response_groups_defines_and_reports_engine_errors():
    obs = {"resourceType": "Observation", "id": "o1", "code": {"coding": [{"code": "2823-3", "display": "Potassium"}]},
           "effectiveDateTime": "2024-01-02", "valueQuantity": {"value": 4.1, "unit": "mmol/L"}, "status": "final"}
    response = {"resourceType": "Parameters", "parameter": [
        {"name": "Patient", "resource": {"resourceType": "Patient", "id": "p"}},
        {"name": "Potassium", "resource": obs}, {"name": "Potassium", "resource": dict(obs, id="o2")},
        {"name": "Latest K Value", "valueQuantity": {"value": 4.1, "unit": "mmol/L"}},
        {"name": "Check 1", "valueBoolean": True}, {"name": "Applicability", "valueBoolean": False},
        {"name": "CardSummary", "valueString": "s"}, {"name": "Empty", "valueBoolean": None},
    ]}
    values, error = parse_evaluate_response(response)
    assert error is None
    assert [r["id"] for r in values["Potassium"]] == ["o1", "o2"]
    assert values["Potassium"][0] == {"resourceType": "Observation", "id": "o1", "display": "Potassium", "date": "2024-01-02", "value": "4.1 mmol/L", "status": "final"}
    assert values["Latest K Value"] == {"value": 4.1, "unit": "mmol/L"} and values["Check 1"] is True and values["Applicability"] is False
    values, error = parse_evaluate_response({"parameter": [{"name": "evaluation error", "resource": {"resourceType": "OperationOutcome", "issue": [{"severity": "error", "diagnostics": "ClassCastException"}]}}]})
    assert values == {} and error == "ClassCastException"
    assert summarize_resource({"resourceType": "MedicationRequest", "id": "m", "medicationCodeableConcept": {"text": "lisinopril"}, "authoredOn": "2023-05-01", "status": "active"})["display"] == "lisinopril"


def _row(**over):
    base = dict(service_id="k-check", service_type="rule-based", name="K", description=None, hook_type="patient-view", conditions=dict(RULE),
                card_config=dict(CARD), prefetch_config=None, cql_source="library KCheck", id=7, version=2, status="DRAFT",
                library_canonical_url="http://h/Library/DraftKCheck1", plan_definition_canonical_url="http://h/PlanDefinition/k-check")
    base.update(over)
    return MagicMock(**base)


def _svc_with(row, hapi=None):
    result = MagicMock(); result.scalar_one_or_none.return_value = row; result.all.return_value = []
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    return VisualBuilderService(db=db, hapi_client=hapi or AsyncMock())


@pytest.mark.asyncio
async def test_test_step_explains_the_rule_from_every_define():
    svc = _svc_with(_row())
    values = {"ACEi": [{"resourceType": "MedicationRequest", "id": "m1", "display": "lisinopril"}], "Potassium": None,
              "Latest K": None, "Latest K Value": None, "Latest K Date": None,
              "Check 2": True, "Check 1": True, "Applicability": True, "CardSummary": CARD["summary"], "CardDetail": "d"}
    bridge = MagicMock(); bridge.evaluate = AsyncMock(return_value=EvaluateResult(values=values, error=None, raw_response={}, elapsed_ms=120.4))
    out = await svc._explain(svc_row := _row(), bridge, "p1")
    bridge.evaluate.assert_awaited_with("DraftKCheck1", subject_ref="Patient/p1")
    assert out["applicability"] is True and out["error"] is None and out["elapsed_ms"] == 120
    assert out["sets"] == [{"name": "ACEi", "count": 1, "items": values["ACEi"]}, {"name": "Potassium", "count": 0, "items": []}]
    assert out["named"] == [{"name": "Latest K", "value": None, "quantity": None, "date": None}]
    assert [c["name"] for c in out["checks"]] == ["Check 1", "Check 2"]
    assert out["card"] == {"summary": CARD["summary"], "detail": "d"}
    # a cql-based service: defines ungrouped
    out = await svc._explain(_row(service_type="cql-based", conditions=[]), bridge, "p1")
    assert "defines" in out and "sets" not in out


@pytest.mark.asyncio
async def test_cohort_preview_evaluates_each_patient_in_turn():
    hapi = AsyncMock()
    hapi.search = AsyncMock(return_value={"entry": [
        {"resource": {"id": "p1", "name": [{"given": ["Ann"], "family": "A"}], "birthDate": "1950-01-01", "gender": "female"}},
        {"resource": {"id": "p2", "name": [{"family": "B"}]}},
        {"resource": {"id": "p3"}}]})
    svc = _svc_with(_row(), hapi)
    results = iter([EvaluateResult({"Applicability": True}, None, {}, 90.0), EvaluateResult({"Applicability": False}, None, {}, 80.0), EvaluateResult({}, "boom", {}, 10.0)])
    with patch("api.cds_studio.visual_builder_service.CQLBridge") as Bridge:
        Bridge.return_value.evaluate = AsyncMock(side_effect=lambda *a, **k: next(results))
        out = await svc.preview_cohort(service_id="k-check", limit=3, current_user=MagicMock())
    hapi.search.assert_awaited_with("Patient", {"_count": 3, "_elements": "id,name,birthDate,gender"})
    assert (out.evaluated, out.fired, out.errors) == (3, 1, 1)
    assert out.patients[0] == {"patient_id": "p1", "name": "Ann A", "birth_date": "1950-01-01", "gender": "female", "fired": True, "elapsed_ms": 90, "error": None}
    assert out.patients[2]["error"] == "boom" and out.patients[2]["fired"] is False
    with pytest.raises(HTTPException) as exc:
        await _svc_with(_row(service_type="condition-based")).preview_cohort(service_id="k-check", limit=3, current_user=MagicMock())
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_deploy_is_refused_when_the_rule_cannot_evaluate_and_proceeds_when_it_can():
    hapi = AsyncMock(); hapi.search = AsyncMock(return_value={"entry": [{"resource": {"id": "p1"}}]})
    row = _row()
    svc = _svc_with(row, hapi); svc._delete_superseded_library = AsyncMock()
    from api.cds_studio.visual_service_config import ServiceDeploymentRequest
    req = ServiceDeploymentRequest(deployed_by="t", notes=None)
    with patch("api.cds_studio.visual_builder_service.CQLBridge") as Bridge, \
         patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)) as mat:
        Bridge.return_value.evaluate = AsyncMock(return_value=EvaluateResult({}, "ClassCastException in SearchTask", {}, 50.0))
        with pytest.raises(HTTPException) as exc:
            await svc.deploy_visual_service(service_id="k-check", deployment=req, current_user=MagicMock())
        assert exc.value.status_code == 422 and "ClassCastException" in exc.value.detail
        mat.assert_not_awaited()
        assert row.status == "DRAFT"
        Bridge.return_value.evaluate = AsyncMock(return_value=EvaluateResult({"Applicability": False}, None, {}, 50.0))
        await svc.deploy_visual_service(service_id="k-check", deployment=req, current_user=MagicMock())
        Bridge.return_value.evaluate.assert_awaited_with("DraftKCheck1", subject_ref="Patient/p1", expressions=["Applicability"])
        mat.assert_awaited_once()
    assert row.status == "ACTIVE"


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


@pytest.mark.asyncio
async def test_test_step_reports_an_engine_error_once_even_when_apply_also_surfaced_it():
    from api.cds_hooks.cql_bridge import ApplyResult, ValidationIssue
    from api.cds_studio.visual_service_config import ServiceTestRequest
    svc = _svc_with(_row())
    boom = "class CompositeParam cannot be cast to class DateParam"
    with patch("api.cds_studio.visual_builder_service.CQLBridge") as Bridge:
        Bridge.return_value.apply = AsyncMock(return_value=ApplyResult(cards=[], warnings=[ValidationIssue("error", f"Condition expression Applicability encountered exception: {boom}")], raw_response={}, elapsed_ms=50.0))
        Bridge.return_value.evaluate = AsyncMock(return_value=EvaluateResult({}, boom, {}, 40.0))
        out = await svc.test_visual_service(service_id="k-check", test_request=ServiceTestRequest(patient_id="p1"), current_user=MagicMock(id="u"))
    assert len(out.errors) == 1 and boom in out.errors[0] and out.executed is False
    assert out.explanation["error"] == boom


@pytest.mark.asyncio
async def test_seed_reconcile_runs_in_one_worker_only():
    from api.cds_studio import seed_reconcile
    calls = []

    class _Session:
        def __init__(self, got):
            self.got = got
        async def __aenter__(self):
            return self
        async def __aexit__(self, *a):
            return False
        async def execute(self, stmt, params=None):
            calls.append(str(stmt))
            r = MagicMock(); r.scalar.return_value = self.got; return r

    with patch.object(seed_reconcile, "reconcile_visual_services", AsyncMock(return_value=["x"])) as rec:
        await seed_reconcile._run_with_retries(lambda: _Session(False), AsyncMock())
        rec.assert_not_awaited()
        await seed_reconcile._run_with_retries(lambda: _Session(True), AsyncMock())
        rec.assert_awaited_once()
    assert any("pg_try_advisory_lock" in c for c in calls) and any("pg_advisory_unlock" in c for c in calls)


# ---- the retired visual tree (phase 3b) ---------------------------------------

LEGACY_TREE = [{"type": "group", "operator": "AND", "conditions": [
    {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": None},
    {"type": "condition", "dataSource": "medications", "operator": "exists", "value": None, "catalogSelection": None}]}]


def _create_request(service_type, conditions):
    from api.cds_studio.visual_service_config import VisualServiceConfigCreate
    return VisualServiceConfigCreate(service_id="legacy-api", name="Legacy", service_type=service_type, hook_type="patient-view",
                                     conditions=conditions, card=CARD, display_config={"presentationMode": "popup"}, created_by="t")


@pytest.mark.asyncio
async def test_create_with_a_legacy_tree_stores_a_rule_based_row():
    svc = _svc_with(None)
    svc.db.add = MagicMock(); svc.db.refresh = AsyncMock()
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)):
        await svc.create_visual_service(config=_create_request("condition-based", LEGACY_TREE), current_user=MagicMock(id="u"))
    row = svc.db.add.call_args.args[0]
    assert row.service_type == "rule-based" and row.conditions["rule_version"] == 2
    assert 'define "Check 1": AgeInYears() >= 65' in row.cql_source and 'define "Check 2": exists' in row.cql_source


@pytest.mark.asyncio
async def test_create_with_a_tree_no_rule_can_express_is_a_400_naming_the_reason():
    tree = [{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "nonsense", "operator": "exists", "value": None, "catalogSelection": None}]}]
    with pytest.raises(HTTPException) as exc:
        await _svc_with(None).create_visual_service(config=_create_request("medication-based", tree), current_user=MagicMock(id="u"))
    assert exc.value.status_code == 400 and "retired" in exc.value.detail and "Rule Builder" in exc.value.detail


@pytest.mark.asyncio
async def test_a_row_the_migration_could_not_convert_cannot_test_or_deploy_until_resaved():
    from api.cds_studio.visual_service_config import ServiceDeploymentRequest, ServiceTestRequest
    row = _row(service_type="condition-based", conditions=[{"field": "x"}], cql_source=None, library_canonical_url=None)
    svc = _svc_with(row)
    out = await svc.test_visual_service(service_id="k-check", test_request=ServiceTestRequest(patient_id="p1"), current_user=MagicMock(id="u"))
    assert out.executed is False and "retired" in out.errors[0]
    with pytest.raises(HTTPException) as exc:
        await svc.deploy_visual_service(service_id="k-check", deployment=ServiceDeploymentRequest(deployed_by="t", notes=None), current_user=MagicMock())
    assert exc.value.status_code == 400 and row.status == "DRAFT"


@pytest.mark.asyncio
async def test_updating_such_a_row_with_a_tree_or_a_rule_makes_it_rule_based():
    from api.cds_studio.visual_service_config import VisualServiceConfigUpdate
    row = _row(service_type="condition-based", conditions=[{"field": "x"}], cql_source=None, library_canonical_url=None)
    svc = _svc_with(row)
    with patch("api.cds_studio.visual_builder_service.materialize_cql_service", AsyncMock(return_value=ARTIFACTS)):
        await svc.update_visual_service(service_id="k-check", update=VisualServiceConfigUpdate(conditions=LEGACY_TREE), current_user=MagicMock(id="u"))
    assert row.service_type == "rule-based" and row.conditions["rule_version"] == 2 and "AgeInYears() >= 65" in row.cql_source
