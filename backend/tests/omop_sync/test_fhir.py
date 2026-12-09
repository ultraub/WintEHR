"""Paging must not depend on the server honouring `_count`: HAPI caps a page
at its max_page_size, so a page smaller than requested is not the last one."""

import pytest

from omop_sync import fhir


class FakeResponse:
    def __init__(self, entries):
        self._entries = entries

    def raise_for_status(self):
        pass

    def json(self):
        return {"resourceType": "Bundle", "entry": self._entries}


class FakeHapi:
    """Serves `total` Observations, never more than `cap` per page."""

    def __init__(self, total, cap):
        self.total, self.cap, self.calls = total, cap, []

    async def get(self, url, params=None, headers=None):
        self.calls.append(dict(params))
        offset, count = params["_offset"], min(params["_count"], self.cap)
        ids = range(offset, min(offset + count, self.total))
        return FakeResponse([{"resource": {"resourceType": "Observation", "id": str(i)}} for i in ids])


async def collect(http, page_size):
    seen = []
    async for batch in fhir.pages(http, "http://hapi/fhir", "Observation", {}, page_size):
        seen.extend(r["id"] for r in batch)
    return seen


@pytest.mark.asyncio
async def test_reads_everything_when_the_server_caps_the_page_below_the_request():
    http = FakeHapi(total=1200, cap=500)
    seen = await collect(http, page_size=1000)
    assert len(seen) == 1200 and len(set(seen)) == 1200
    assert [c["_offset"] for c in http.calls] == [0, 500, 1000, 1200]


@pytest.mark.asyncio
async def test_stops_on_the_first_empty_page():
    http = FakeHapi(total=7, cap=500)
    assert await collect(http, page_size=5) == [str(i) for i in range(7)]
    assert [c["_offset"] for c in http.calls] == [0, 5, 7]


@pytest.mark.asyncio
async def test_all_ids_asks_for_ids_only():
    http = FakeHapi(total=3, cap=500)
    assert await fhir.all_ids(http, "http://hapi/fhir", "Observation") == {"0", "1", "2"}
    assert http.calls[0]["_elements"] == "id" and http.calls[0]["_sort"] == "_id"
