"""Reading from HAPI: paged searches, addressed to the internal base URL."""

from __future__ import annotations

from datetime import datetime
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx

from services.hapi_fhir_client import next_page_url

# HAPI reuses a recent search's results unless told not to.
HEADERS = {"Accept": "application/fhir+json", "Cache-Control": "no-cache"}


async def pages(http: httpx.AsyncClient, base_url: str, resource_type: str,
                params: Dict[str, Any]) -> AsyncIterator[List[Dict[str, Any]]]:
    url: Optional[str] = f"{base_url}/{resource_type}"
    query: Optional[Dict[str, Any]] = params
    while url:
        response = await http.get(url, params=query, headers=HEADERS)
        response.raise_for_status()
        bundle = response.json()
        resources = [e["resource"] for e in bundle.get("entry") or []
                     if (e.get("resource") or {}).get("resourceType") == resource_type]
        if resources:
            yield resources
        url, query = next_page_url(bundle, base_url), None


def changed_since(since: Optional[datetime], page_size: int) -> Dict[str, Any]:
    params: Dict[str, Any] = {"_count": page_size, "_sort": "_lastUpdated"}
    if since is not None:
        params["_lastUpdated"] = f"ge{since.isoformat()}"
    return params


async def all_ids(http: httpx.AsyncClient, base_url: str, resource_type: str, page_size: int = 1000) -> set:
    ids = set()
    async for batch in pages(http, base_url, resource_type, {"_count": page_size, "_elements": "id"}):
        ids.update(r["id"] for r in batch)
    return ids
