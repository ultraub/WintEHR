"""VisualServiceProvider — the outgoing HAPI searches.

The suite fakes HAPI, so a search that returns the wrong page passes every
test; this pins the request shape instead (the pattern in
docs/ARCHITECTURE_DEBT.md for bugs the fake cannot see).
"""
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest

from api.cds_studio.visual_service_provider import VisualServiceProvider

REQ = None  # the request is only read for prefetch, which these sources do not use


def _provider():
    p = VisualServiceProvider(db=AsyncMock())
    p.hapi_client = AsyncMock()
    p._cache = {}  # execute() creates this per call
    p.hapi_client.search = AsyncMock(return_value={"resourceType": "Bundle", "entry": []})
    return p


@pytest.mark.asyncio
async def test_set_valued_sources_ask_for_the_whole_list():
    """B22: HAPI pages at 20 by default; a Synthea adult with 27 active
    problems had "CKD stage 3" on page two and the rule never fired."""
    p = _provider()
    await p._fetch_data_source_value("conditions", "pat-1", REQ, None)
    args = p.hapi_client.search.await_args.args
    assert args[0] == "Condition"
    assert args[1]["patient"] == "pat-1"
    assert int(args[1]["_count"]) >= 100


@pytest.mark.asyncio
async def test_point_lookups_keep_their_own_count():
    p = _provider()
    await p._fetch_data_source_value("lab.value", "pat-1", REQ, {"code": "4548-4"})
    args = p.hapi_client.search.await_args.args
    assert args[0] == "Observation"
    assert args[1]["_count"] == "1" and args[1]["_sort"] == "-date" and args[1]["code"] == "4548-4"


@pytest.mark.asyncio
async def test_search_cache_is_keyed_on_the_effective_params():
    p = _provider()
    await p._fetch_data_source_value("conditions", "pat-1", REQ, None)
    await p._fetch_data_source_value("conditions", "pat-1", REQ, None)
    assert p.hapi_client.search.await_count == 1


def test_temporal_operators_accept_iso_dates_and_day_counts():
    """B23: encounter.lastDate is an ISO datetime; olderThanDays did int()
    on it and fell to the except branch, so the rule never fired."""
    p = _provider()
    assert p._apply_operator("1983-08-13T20:47:51+00:00", "olderThanDays", 180) is True
    assert p._apply_operator("1983-08-13T20:47:51+00:00", "withinDays", 180) is False
    today = datetime.now(timezone.utc).date().isoformat()
    assert p._apply_operator(today, "withinDays", 30) is True
    assert p._apply_operator(15841, "olderThanDays", 1095) is True
    assert p._apply_operator(None, "olderThanDays", 1095) is True
    assert p._apply_operator(None, "withinDays", 30) is False
