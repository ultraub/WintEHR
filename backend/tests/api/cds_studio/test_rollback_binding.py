"""rollback_service — what it binds into the UPDATE (B25).

asyncpg binds jsonb from text. The suite's fake db accepts any Python
value, so passing the version row's list/dict straight through passed
every test and failed on the box with "'list' object has no attribute
'encode'". This pins the bound values.
"""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from api.cds_studio.models import RollbackRequest
from api.cds_studio.service import CDSStudioService


@pytest.mark.asyncio
async def test_rollback_binds_jsonb_columns_as_text():
    version_row = ([{"type": "group", "operator": "AND", "conditions": []}], {"summary": "x"}, {"presentationMode": "popup"}, None, "define Applicability: true")
    config_row = (7, 3, "DRAFT", "condition-based", "Name", None, "patient-view", None, {}, None, None)
    calls = []

    async def execute(stmt, params=None):
        calls.append((str(stmt), params))
        if "FROM cds_visual_builder.service_versions" in str(stmt):
            return MagicMock(fetchone=MagicMock(return_value=version_row))
        if "SELECT id, version, status" in str(stmt):
            return MagicMock(fetchone=MagicMock(return_value=config_row))
        return MagicMock()

    db = SimpleNamespace(execute=execute, commit=AsyncMock())
    svc = CDSStudioService(db=db)
    result = await svc.rollback_service("svc-1", RollbackRequest(target_version="1"))

    assert result["success"] is True and result["new_version"] == "3" and result["redeployed"] is False
    update = next(p for stmt, p in calls if "UPDATE cds_visual_builder.service_configs" in stmt)
    assert isinstance(update["conditions"], str) and json.loads(update["conditions"]) == version_row[0]
    assert isinstance(update["card_config"], str) and update["prefetch_config"] is None
    assert update["cql_source"] == version_row[4]
    update_sql = next(stmt for stmt, p in calls if "UPDATE cds_visual_builder.service_configs" in stmt)
    assert "CAST(:conditions AS jsonb)" in update_sql


@pytest.mark.asyncio
async def test_rollback_of_a_live_cql_service_redeploys_and_drops_the_old_library(monkeypatch):
    version_row = ([], {"summary": "x"}, {"presentationMode": "popup"}, None, "define Applicability: true")
    config_row = (7, 3, "ACTIVE", "cql-based", "Name", None, "patient-view", "define Applicability: true", {}, None,
                  "http://wintehr.example.org/Library/DraftNameabc123")

    async def execute(stmt, params=None):
        if "FROM cds_visual_builder.service_versions" in str(stmt):
            return MagicMock(fetchone=MagicMock(return_value=version_row))
        if "SELECT id, version, status" in str(stmt):
            return MagicMock(fetchone=MagicMock(return_value=config_row))
        return MagicMock()

    artifacts = SimpleNamespace(library_canonical_url="http://wintehr.example.org/Library/NameV103",
                                plan_definition_canonical_url="http://wintehr.example.org/PlanDefinition/svc-1")
    materialize = AsyncMock(return_value=artifacts)
    monkeypatch.setattr("api.cds_studio.cql_artifact_builder.materialize_cql_service", materialize)

    svc = CDSStudioService(db=SimpleNamespace(execute=execute, commit=AsyncMock()))
    svc.hapi_client = AsyncMock()
    result = await svc.rollback_service("svc-1", RollbackRequest(target_version="1"))

    assert result["redeployed"] is True and result["new_version"] == "3"
    assert materialize.await_args.kwargs["stable"] is True
    assert materialize.await_args.kwargs["library_version"] == "1.0.3"
    svc.hapi_client.delete.assert_awaited_once_with("Library", "DraftNameabc123")
