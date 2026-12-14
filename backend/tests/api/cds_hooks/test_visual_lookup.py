"""load_visual_config — how a hook call finds the Studio row (B24)."""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from api.cds_hooks.service import load_visual_config

PD = {
    "resourceType": "PlanDefinition", "id": "vb-ckd-nephrology-referral",
    "extension": [{"url": "http://wintehr.local/fhir/StructureDefinition/visual-service-id", "valueInteger": 11}],
}


def _db(*rows):
    db = AsyncMock()
    results = [MagicMock(scalar_one_or_none=MagicMock(return_value=r)) for r in rows]
    db.execute = AsyncMock(side_effect=results)
    return db


@pytest.mark.asyncio
async def test_row_is_found_by_its_stable_service_id():
    row = SimpleNamespace(id=16, service_id="ckd-nephrology-referral")
    db = _db(row)
    assert await load_visual_config(db, "ckd-nephrology-referral", PD) is row
    assert db.execute.await_count == 1


@pytest.mark.asyncio
async def test_integer_extension_is_only_a_fallback():
    """A reseed recreated the rows with new primary keys; the PlanDefinition
    still said 11. Every hook call 500'd until lookup went by service_id."""
    legacy = SimpleNamespace(id=11, service_id="old-name")
    db = _db(None, legacy)
    assert await load_visual_config(db, "renamed", PD) is legacy
    assert db.execute.await_count == 2


@pytest.mark.asyncio
async def test_missing_row_and_no_extension_is_none():
    db = _db(None)
    assert await load_visual_config(db, "ghost", {"resourceType": "PlanDefinition", "id": "vb-ghost"}) is None
