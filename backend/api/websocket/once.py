"""Remember a key briefly, across uvicorn workers, to drop a repeat.

A write made through the backend is announced twice: once by the proxy or
HAPIFHIRClient that performed it, and once by HAPI's REST-hook Subscription
(api/fhir/hapi_subscription.py). The two can land on different workers, so
the "seen" set lives in Redis when REDIS_URL is set, with the in-process
fallback that `auth/session_store.py` and `websocket/relay.py` use.
"""

from __future__ import annotations

import logging
import os
import time
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

DEFAULT_TTL_SECONDS = 30


class OnceStore:
    """`first_time(key)` is True once per key per TTL window."""

    def __init__(
        self,
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
        redis_url: Optional[str] = None,
        redis_client: Any = None,
        prefix: str = "wintehr:once:",
    ):
        self.ttl_seconds = ttl_seconds
        self.prefix = prefix
        self._redis_url = redis_url if redis_url is not None else os.getenv("REDIS_URL")
        self._redis = redis_client
        self._redis_checked = redis_client is not None
        self._memory: Dict[str, float] = {}

    async def _client(self) -> Any:
        if self._redis_checked:
            return self._redis
        self._redis_checked = True
        if not self._redis_url:
            return None
        try:
            import redis.asyncio as aioredis

            client = aioredis.from_url(self._redis_url, socket_connect_timeout=3)
            await client.ping()
        except Exception as exc:  # noqa: BLE001 — any failure means "no shared store"
            logger.warning(
                "OnceStore: Redis at %s unreachable (%s); duplicate suppression is "
                "per worker only.", self._redis_url, exc,
            )
            return None
        self._redis = client
        return client

    @property
    def shared(self) -> bool:
        return self._redis is not None

    async def first_time(self, key: str) -> bool:
        client = await self._client()
        if client is not None:
            try:
                return bool(await client.set(self.prefix + key, "1", nx=True, ex=self.ttl_seconds))
            except Exception as exc:  # noqa: BLE001 — degrade to in-process
                logger.warning("OnceStore: Redis error (%s); checking in process", exc)
        now = time.monotonic()
        if len(self._memory) > 1000:
            self._memory = {k: t for k, t in self._memory.items() if t > now}
        if self._memory.get(key, 0.0) > now:
            return False
        self._memory[key] = now + self.ttl_seconds
        return True
