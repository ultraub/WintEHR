"""POST /api/cds-visual-builder/rules/compile — the Show CQL tab's endpoint."""
from unittest.mock import AsyncMock, MagicMock

import pytest

from api.cds_studio.visual_builder_service import VisualBuilderService, _RuleCompileRequest

TREE = [{"type": "group", "operator": "AND", "conditions": [
    {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": None},
]}]


def _service():
    return VisualBuilderService(db=MagicMock(), hapi_client=MagicMock())


@pytest.mark.asyncio
async def test_legacy_tree_compiles_without_touching_hapi():
    res = await _service().compile_rule_preview(body=_RuleCompileRequest(service_id="beers-check", conditions=TREE, card_config={"summary": "Check Beers"}))
    assert res.ok and res.library_name == "BeersCheck" and res.issues == [] and res.hapi_issues == []
    assert "define Applicability: AgeInYears() >= 65" in res.cql
    assert "define CardSummary: 'Check Beers'" in res.cql
    assert res.rule["rule_version"] == 2


@pytest.mark.asyncio
async def test_rule_document_is_compiled_as_is():
    rule = {"rule_version": 2, "sets": {"Visits": {"kind": "Encounter", "window": {"last": 1, "unit": "years"}}}, "named": {},
            "when": {"not": {"exists": "Visits"}}, "card": {"summary": "No visit in a year"}}
    res = await _service().compile_rule_preview(body=_RuleCompileRequest(conditions=rule))
    assert res.ok and 'not exists "Visits"' in res.cql and res.warnings == ["set 'Visits': no code filter, the retrieve reads every Encounter of the patient"]


@pytest.mark.asyncio
async def test_unmappable_tree_returns_issues_not_500():
    tree = [{"type": "group", "operator": "AND", "conditions": [{"type": "condition", "dataSource": "lab.value", "operator": ">", "value": "9"}]}]
    res = await _service().compile_rule_preview(body=_RuleCompileRequest(conditions=tree))
    assert not res.ok and res.cql == "" and any("needs a catalog selection" in i for i in res.issues)


@pytest.mark.asyncio
async def test_invalid_rule_document_returns_issues():
    rule = {"rule_version": 2, "sets": {}, "named": {}, "when": {"exists": "Nope"}, "card": {"summary": "x"}}
    res = await _service().compile_rule_preview(body=_RuleCompileRequest(conditions=rule))
    assert not res.ok and any("unknown set" in i for i in res.issues)


@pytest.mark.asyncio
async def test_validate_on_hapi_uses_the_bridge():
    bridge = MagicMock()
    issue = MagicMock(severity="error", diagnostics="boom")
    bridge.validate_cql = AsyncMock(return_value=MagicMock(ok=False, issues=[issue]))
    res = await _service().compile_rule_preview(body=_RuleCompileRequest(conditions=TREE, validate_on_hapi=True), bridge=bridge)
    assert not res.ok and res.cql and res.hapi_issues[0].diagnostics == "boom"
    bridge.validate_cql.assert_awaited_once_with(res.cql)
