"""Start-up reconcile after the Python evaluator retired (rule engine 3b).

Every visual row must be a rule HAPI runs: convertible trees become rule
documents, unconvertible ones are set INACTIVE and dropped from discovery,
rule rows with no Library are materialised. test_rule_based_services.py
covers materialisation and the single-worker lock.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from api.cds_studio import seed_reconcile
from api.cds_studio.seed_reconcile import is_evaluable_condition_tree, migrate_legacy_condition_trees, reconcile_visual_services
from services.hapi_fhir_client import FHIRClientError


GOOD_TREE = [{"type": "group", "operator": "AND", "conditions": [
    {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": None}]}]
LEGACY_TREE = [{"field": "patient.age", "operator": ">=", "value": "65"}]
UNCONVERTIBLE_TREE = [{"type": "group", "operator": "AND", "conditions": [
    {"type": "condition", "dataSource": "nonsense", "operator": "exists", "value": None, "catalogSelection": None}]}]


def _row(service_id, service_type="condition-based", conditions=None, status="ACTIVE"):
    return MagicMock(service_id=service_id, name=service_id.title(), description=None, hook_type="patient-view",
                     service_type=service_type, version=1, status=status, conditions=GOOD_TREE if conditions is None else conditions,
                     card_config={"summary": "s", "indicator": "info"}, prefetch_config=None, id=1, cql_source=None,
                     library_canonical_url=None, plan_definition_canonical_url=None)


def _db(rows):
    result = MagicMock(); result.scalars.return_value.all.return_value = rows; result.all.return_value = []
    db = AsyncMock(); db.execute = AsyncMock(return_value=result)
    return db


def _hapi():
    hapi = AsyncMock()
    hapi.delete = AsyncMock(side_effect=FHIRClientError("gone", status_code=404))
    return hapi


@pytest.mark.asyncio
async def test_convertible_trees_become_rule_rows_whatever_legacy_type_they_carried():
    rows = [_row("elderly"), _row("meds", service_type="medication-based")]
    db = _db(rows); hapi = _hapi()
    assert await migrate_legacy_condition_trees(db, hapi) == ["elderly", "meds"]
    for row in rows:
        assert row.service_type == "rule-based" and row.conditions["rule_version"] == 2
        assert 'define "Check 1": AgeInYears() >= 65' in row.cql_source and row.status == "ACTIVE"
    hapi.delete.assert_not_awaited()
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_unconvertible_and_legacy_shape_rows_are_set_inactive_and_dropped_from_discovery():
    bad = _row("legacy", conditions=LEGACY_TREE)
    worse = _row("stringy", conditions=UNCONVERTIBLE_TREE)
    draft = _row("draft", conditions=LEGACY_TREE, status="DRAFT")
    db = _db([bad, worse, draft]); hapi = _hapi()
    assert await migrate_legacy_condition_trees(db, hapi) == []
    assert bad.status == "INACTIVE" and worse.status == "INACTIVE" and draft.status == "DRAFT"
    assert bad.service_type == "condition-based"  # the tree is kept for someone to rebuild from
    assert sorted(c.args[1] for c in hapi.delete.await_args_list) == ["vb-draft", "vb-legacy", "vb-stringy"]
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_hapi_outage_while_dropping_a_plan_definition_is_logged_not_fatal(caplog):
    bad = _row("legacy", conditions=LEGACY_TREE)
    hapi = AsyncMock(); hapi.delete = AsyncMock(side_effect=FHIRClientError("down", status_code=503))
    assert await migrate_legacy_condition_trees(_db([bad]), hapi) == []
    assert bad.status == "INACTIVE" and "Could not delete PlanDefinition/vb-legacy" in caplog.text


@pytest.mark.asyncio
async def test_reconcile_runs_migration_then_materialisation():
    db = _db([]); hapi = _hapi()
    with patch.object(seed_reconcile, "migrate_legacy_condition_trees", AsyncMock(return_value=["a"])) as mig, \
         patch.object(seed_reconcile, "materialize_rule_services", AsyncMock(return_value=["a", "b"])) as mat:
        assert await reconcile_visual_services(db, hapi) == ["a", "b"]
    mig.assert_awaited_once_with(db, hapi); mat.assert_awaited_once_with(db, hapi)


@pytest.mark.asyncio
async def test_hapi_outage_during_materialisation_propagates_so_the_caller_retries():
    row = _row("k", service_type="rule-based", conditions={"rule_version": 2, "sets": [], "named": [], "when": {"age": {"op": ">=", "value": 65}}})
    hapi = AsyncMock(); hapi.read = AsyncMock(side_effect=FHIRClientError("down", status_code=503))
    row.library_canonical_url = "http://h/Library/K"; row.plan_definition_canonical_url = "http://h/PlanDefinition/k"
    with pytest.raises(FHIRClientError):
        await reconcile_visual_services(_db([row]), hapi)


def test_is_evaluable_condition_tree():
    assert is_evaluable_condition_tree(GOOD_TREE)
    assert not is_evaluable_condition_tree(LEGACY_TREE)
    assert not is_evaluable_condition_tree([]) and not is_evaluable_condition_tree({"rule_version": 2})
