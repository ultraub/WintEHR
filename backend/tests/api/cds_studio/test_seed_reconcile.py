"""Seeded visual services get the PlanDefinition the deploy step would have made.

Before seed_reconcile.py, postgres-init/07 inserted ACTIVE rows with no
`vb-*` PlanDefinition in HAPI, so the six examples every deployment shipped
were neither listed in the Studio nor fired by any hook (found in the
December 2026 CDS Studio deep dive).
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from api.cds_studio import seed_reconcile
from api.cds_studio.seed_reconcile import is_evaluable_condition_tree, reconcile_visual_services


@pytest.fixture(autouse=True)
def _only_the_plan_definition_stage(monkeypatch):
    """These tests cover the last reconcile stage (a `vb-*` PlanDefinition for
    a row the Python evaluator still runs). The two earlier stages, migrating
    condition trees to rule documents and materialising rule rows, have their
    own tests in test_rule_based_services.py."""
    monkeypatch.setattr(seed_reconcile, "migrate_legacy_condition_trees", AsyncMock(return_value=[]))
    monkeypatch.setattr(seed_reconcile, "materialize_rule_services", AsyncMock(return_value=[]))
from api.cds_studio.visual_builder_service import build_visual_plan_definition
from services.hapi_fhir_client import FHIRClientError


GOOD_TREE = [{"type": "group", "operator": "AND", "conditions": [
    {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": None}]}]
LEGACY_TREE = [{"field": "patient.age", "operator": ">=", "value": "65"}]


def _row(service_id, service_type="condition-based", conditions=None, **extra):
    return SimpleNamespace(
        id=extra.get("id", 1), service_id=service_id, name=extra.get("name", service_id.title()),
        description=None, hook_type=extra.get("hook_type", "patient-view"),
        service_type=service_type, version=extra.get("version", 1), status="ACTIVE",
        conditions=GOOD_TREE if conditions is None else conditions,
    )


def _db_returning(rows):
    scalars = MagicMock()
    scalars.all.return_value = rows
    result = MagicMock()
    result.scalars.return_value = scalars
    db = AsyncMock()
    db.execute = AsyncMock(return_value=result)
    return db


def _hapi(existing):
    hapi = AsyncMock()

    async def read(resource_type, resource_id):
        if resource_id in existing:
            return {"resourceType": resource_type, "id": resource_id}
        raise FHIRClientError(f"{resource_type}/{resource_id} not found", status_code=404)

    hapi.read = AsyncMock(side_effect=read)
    hapi.update = AsyncMock(side_effect=lambda rt, rid, body: {**body, "id": rid})
    return hapi


@pytest.mark.asyncio
async def test_creates_plan_definitions_only_for_rows_that_lack_one():
    db = _db_returning([_row("a1c-poor-control"), _row("ckd-nephrology-referral", id=2)])
    hapi = _hapi(existing={"vb-a1c-poor-control"})

    fixed = await reconcile_visual_services(db, hapi)

    assert fixed == ["ckd-nephrology-referral"]
    hapi.update.assert_awaited_once()
    resource_type, resource_id, body = hapi.update.await_args.args
    assert (resource_type, resource_id) == ("PlanDefinition", "vb-ckd-nephrology-referral")
    assert body == build_visual_plan_definition(_row("ckd-nephrology-referral", id=2))


@pytest.mark.asyncio
async def test_cql_rows_are_left_alone():
    """CQL services own a PlanDefinition from their save step (id = service_id,
    not vb-*); re-creating a vb-* twin would list them twice."""
    db = _db_returning([_row("senior-cql", service_type="cql-based")])
    hapi = _hapi(existing=set())

    assert await reconcile_visual_services(db, hapi) == []
    hapi.read.assert_not_awaited()
    hapi.update.assert_not_awaited()


@pytest.mark.asyncio
async def test_hapi_outage_propagates_so_the_caller_retries():
    db = _db_returning([_row("a1c-poor-control")])
    hapi = AsyncMock()
    hapi.read = AsyncMock(side_effect=FHIRClientError("connection refused"))

    with pytest.raises(FHIRClientError):
        await reconcile_visual_services(db, hapi)


def test_plan_definition_carries_what_discovery_and_the_registry_read():
    body = build_visual_plan_definition(_row("hypertension-followup", id=7, version=3, hook_type="patient-view"))
    ext = {e["url"].rsplit("/", 1)[-1]: e.get("valueString", e.get("valueInteger")) for e in body["extension"]}
    assert body["id"] == "vb-hypertension-followup"
    assert body["status"] == "active"
    assert ext == {
        "service-origin": "visual-builder",
        "hook-type": "patient-view",
        "hook-service-id": "hypertension-followup",
        "visual-service-id": 7,
        "version": "3",
    }


@pytest.mark.asyncio
async def test_legacy_seed_rows_stay_invisible():
    """The old seed's `{"field": ...}` rows cannot run; giving them a
    PlanDefinition would list six Active services that never fire."""
    db = _db_returning([_row("a1c-monitoring-reminder", conditions=LEGACY_TREE)])
    hapi = _hapi(existing=set())
    assert await reconcile_visual_services(db, hapi) == []
    hapi.update.assert_not_awaited()


def test_is_evaluable_condition_tree():
    assert is_evaluable_condition_tree(GOOD_TREE)
    assert not is_evaluable_condition_tree(LEGACY_TREE)
    assert not is_evaluable_condition_tree([])
    assert not is_evaluable_condition_tree([{"type": "group", "operator": "AND", "conditions": []}])
    nested = [{"type": "group", "operator": "OR", "conditions": [
        {"type": "group", "operator": "AND", "conditions": GOOD_TREE[0]["conditions"]}]}]
    assert is_evaluable_condition_tree(nested)
