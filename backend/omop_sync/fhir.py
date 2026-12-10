"""Reading from HAPI: offset-paged searches against the internal base URL.

Paging uses `_offset`, not the Bundle's `next` link. Found live: with this
deployment's HAPI settings a search followed through its `next` links stops
after 2,500 results, with no error and no further link, while `_offset`
returns every row. Sorting by `_id` keeps the order stable between pages.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

HEADERS = {"Accept": "application/fhir+json", "Cache-Control": "no-cache"}


async def pages(http: httpx.AsyncClient, base_url: str, resource_type: str,
                params: Dict[str, Any], page_size: int = 500) -> AsyncIterator[List[Dict[str, Any]]]:
    """Every matching resource, in `_id` order, however many a page holds.

    The server may return fewer than `page_size` per page (HAPI caps a page
    at its `max_page_size`), so paging ends only on an empty page and the
    offset advances by what was actually returned, never by `page_size`.
    """
    offset = 0
    while True:
        query = {**params, "_count": page_size, "_offset": offset, "_sort": "_id"}
        response = await http.get(f"{base_url}/{resource_type}", params=query, headers=HEADERS)
        response.raise_for_status()
        entries = response.json().get("entry") or []
        if not entries:
            return
        resources = [e["resource"] for e in entries
                     if (e.get("resource") or {}).get("resourceType") == resource_type]
        if resources:
            yield resources
        offset += len(entries)


def changed_since(since: Optional[datetime]) -> Dict[str, Any]:
    return {"_lastUpdated": f"ge{since.isoformat()}"} if since is not None else {}


async def count(http: httpx.AsyncClient, base_url: str, resource_type: str) -> Optional[int]:
    response = await http.get(f"{base_url}/{resource_type}", params={"_summary": "count"}, headers=HEADERS)
    response.raise_for_status()
    return response.json().get("total")


async def all_ids(http: httpx.AsyncClient, base_url: str, resource_type: str, page_size: int = 500) -> set:
    ids = set()
    async for batch in pages(http, base_url, resource_type, {"_elements": "id"}, page_size):
        ids.update(r["id"] for r in batch)
    return ids
