"""Live updates for writes that bypass the backend.

Browser writes are broadcast by the FHIR proxy and service writes by
HAPIFHIRClient. Anything that writes to HAPI directly was invisible to open
screens until a reload: the Vite dev proxy sends `/fhir/R4` straight to
HAPI, and so do the OMOP worker's fixtures, loader scripts, and a student
with Postman. A HAPI REST-hook `Subscription` closes that gap. HAPI calls
this router for every write, and the notification goes out through the
same relay as every other live update.

- `desired_subscription()` is the resource HAPI must hold: criteria `[*]`,
  a rest-hook channel to `/notify`, a shared-secret header, deletes
  included. `HapiSubscriptionBridge.start()` PUTs it at startup, retrying
  until HAPI is up. Every worker does so; the write is idempotent.
- HAPI delivers on `PUT|DELETE /notify/{type}/{id}`. The payload is trusted
  for the type and id only: the resource is re-read from HAPI, so a forged
  notification can at most make screens refresh what HAPI really holds.
- A write made through the backend is announced twice, by the proxy or
  client and then by HAPI. `fhir_notifications.dedupe_key` drops the second.

Env: FHIR_SUBSCRIPTION_ENABLED (default true), FHIR_SUBSCRIPTION_ENDPOINT
(the URL HAPI calls; default the backend container), FHIR_SUBSCRIPTION_SECRET
(default derived from the JWT secret so every worker agrees). HAPI needs
`hapi.fhir.subscription.resthook_enabled: true` (docker-compose.yml).
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
from datetime import datetime, timezone
from typing import Any, Dict, Optional

import httpx
from fastapi import APIRouter, Request, Response

from api.websocket.fhir_notifications import SILENT_RESOURCE_TYPES, notification_service, patient_id_of
from services.hapi_fhir_client import FHIRClientError, HAPIFHIRClient

logger = logging.getLogger(__name__)

SUBSCRIPTION_ID = "wintehr-live-updates"
HEADER_NAME = "X-WintEHR-Subscription-Token"
SEND_DELETES_EXTENSION = "http://hapifhir.io/fhir/StructureDefinition/subscription-send-delete-messages"
DEFAULT_ENDPOINT = "http://emr-backend:8000/api/fhir-subscriptions/notify"
RETRY_SECONDS = 15
MAX_ATTEMPTS = 40  # 10 minutes, longer than a cold HAPI start


def _enabled() -> bool:
    return os.getenv("FHIR_SUBSCRIPTION_ENABLED", "true").strip().lower() in ("1", "true", "yes", "on")


def _secret() -> str:
    explicit = os.getenv("FHIR_SUBSCRIPTION_SECRET", "").strip()
    if explicit:
        return explicit
    seed = os.getenv("JWT_SECRET_KEY") or os.getenv("JWT_SECRET") or "dev-jwt-secret-change-for-production"
    return hashlib.sha256(f"wintehr-fhir-subscription:{seed}".encode()).hexdigest()


def desired_subscription(endpoint: str, secret: str, criteria: str = "[*]") -> Dict[str, Any]:
    """The Subscription HAPI must hold for the bridge to work."""
    return {
        "resourceType": "Subscription",
        "id": SUBSCRIPTION_ID,
        "status": "requested",
        "reason": "WintEHR live updates: announce writes made directly to HAPI",
        "criteria": criteria,
        "channel": {
            # HAPI reads its send-delete-messages flag from the channel element.
            "extension": [{"url": SEND_DELETES_EXTENSION, "valueBoolean": True}],
            "type": "rest-hook",
            "endpoint": endpoint,
            "payload": "application/fhir+json",
            "header": [f"{HEADER_NAME}: {secret}"],
        },
    }


class Counters:
    """Totals across uvicorn workers (Redis INCR), or per process without Redis."""

    def __init__(self, prefix: str, redis_url: Optional[str] = None):
        self.prefix = prefix
        self._redis_url = redis_url if redis_url is not None else os.getenv("REDIS_URL")
        self._redis: Any = None
        self._checked = False
        self._memory: Dict[str, int] = {}

    async def _client(self) -> Any:
        if self._checked:
            return self._redis
        self._checked = True
        if self._redis_url:
            try:
                import redis.asyncio as aioredis

                client = aioredis.from_url(self._redis_url, socket_connect_timeout=3)
                await client.ping()
                self._redis = client
            except Exception as exc:  # noqa: BLE001 — counts stay per worker
                logger.info("Subscription counters are per worker: Redis unreachable (%s)", exc)
        return self._redis

    async def bump(self, name: str) -> None:
        client = await self._client()
        try:
            if client is not None:
                await client.incr(self.prefix + name)
                return
        except Exception:  # noqa: BLE001
            pass
        self._memory[name] = self._memory.get(name, 0) + 1

    async def get(self, name: str) -> int:
        client = await self._client()
        try:
            if client is not None:
                return int(await client.get(self.prefix + name) or 0)
        except Exception:  # noqa: BLE001
            pass
        return self._memory.get(name, 0)


class HapiSubscriptionBridge:
    def __init__(self, hapi: Optional[HAPIFHIRClient] = None):
        self.enabled = _enabled()
        self.endpoint = os.getenv("FHIR_SUBSCRIPTION_ENDPOINT", DEFAULT_ENDPOINT).strip() or DEFAULT_ENDPOINT
        self.criteria = os.getenv("FHIR_SUBSCRIPTION_CRITERIA", "[*]").strip() or "[*]"
        self.secret = _secret()
        self._hapi = hapi
        self._task: Optional[asyncio.Task] = None
        self.state = "enabled" if self.enabled else "disabled"
        self.detail: Optional[str] = None
        self._counts = Counters("wintehr:fhir-subscriptions:")
        self.last_received_at: Optional[str] = None

    @property
    def hapi(self) -> HAPIFHIRClient:
        if self._hapi is None:
            self._hapi = HAPIFHIRClient()
        return self._hapi

    # --- registration -----------------------------------------------------

    def start(self) -> bool:
        """Register the Subscription in the background; returns False when disabled."""
        if not self.enabled:
            logger.info("HAPI subscription bridge disabled (FHIR_SUBSCRIPTION_ENABLED)")
            return False
        self._task = asyncio.get_running_loop().create_task(self._register_with_retry())
        return True

    def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()

    async def _register_with_retry(self) -> None:
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                await self.register()
                return
            except FHIRClientError as exc:
                if exc.status_code in (400, 422):
                    # HAPI refused the resource itself (rest-hook channel off, or a
                    # criteria it cannot parse): retrying will not help.
                    self.state, self.detail = "rejected", str(exc)
                    logger.warning(
                        "HAPI rejected the live-update Subscription (%s). Set "
                        "hapi.fhir.subscription.resthook_enabled: true on hapi-fhir.", exc,
                    )
                    return
                self.state, self.detail = "waiting", str(exc)
            except Exception as exc:  # noqa: BLE001 — keep trying while HAPI starts
                self.state, self.detail = "waiting", str(exc)
            if attempt == 1:
                logger.info("HAPI not ready for the live-update Subscription; retrying (%s)", self.detail)
            await asyncio.sleep(RETRY_SECONDS)
        self.state = "failed"
        logger.warning("Gave up registering the live-update Subscription: %s", self.detail)

    async def register(self) -> Dict[str, Any]:
        """Make HAPI hold the desired Subscription; write only when it differs.

        Every worker runs this at startup. Reading first keeps the usual case
        (already registered) to one GET, and a 409 from HAPI means another
        worker won the race to write the same thing.
        """
        resource = desired_subscription(self.endpoint, self.secret, self.criteria)
        stored = await self._stored()
        if stored is not None and self._matches(stored, resource):
            self.state, self.detail = "registered", None
            return stored
        try:
            stored = await self.hapi.update("Subscription", SUBSCRIPTION_ID, resource)
        except FHIRClientError as exc:
            if exc.status_code != 409:
                raise
            stored = await self._stored()
            if stored is None or not self._matches(stored, resource):
                raise
        self.state, self.detail = "registered", None
        logger.info("Live-update Subscription registered: HAPI -> %s", self.endpoint)
        return stored

    async def _stored(self) -> Optional[Dict[str, Any]]:
        try:
            return await self.hapi.read("Subscription", SUBSCRIPTION_ID)
        except FHIRClientError as exc:
            if exc.status_code in (404, 410):
                return None
            raise

    @staticmethod
    def _matches(stored: Dict[str, Any], wanted: Dict[str, Any]) -> bool:
        """Same criteria and channel (deletes included), and not switched off or errored."""
        if stored.get("status") not in ("requested", "active"):
            return False
        channel = dict(stored.get("channel") or {})
        channel["extension"] = [
            e for e in channel.get("extension") or [] if e.get("url") == SEND_DELETES_EXTENSION
        ]
        channel = {k: v for k, v in channel.items() if k in wanted["channel"]}
        return stored.get("criteria") == wanted["criteria"] and channel == wanted["channel"]

    # --- deliveries ---------------------------------------------------------

    def authorized(self, request: Request) -> bool:
        token = request.headers.get(HEADER_NAME, "")
        return bool(token) and hmac.compare_digest(token, self.secret)

    async def on_write(self, resource_type: str, resource_id: str, delivered_version: Optional[str] = None) -> str:
        """HAPI says a resource was created or updated: announce what HAPI holds.

        HAPI delivers a few seconds after the write, so the re-read may find a
        newer version than the one delivered. The content announced is the
        current one; the action is "created" if either the delivered or the
        current version is the first, so a create followed at once by an
        update still reaches screens as a new item.
        """
        await self._count()
        if resource_type in SILENT_RESOURCE_TYPES:
            return "ignored"
        try:
            resource = await self.hapi.read(resource_type, resource_id)
        except FHIRClientError as exc:
            if exc.status_code in (404, 410):
                return await self.on_delete(resource_type, resource_id, counted=True)
            raise
        version = (resource.get("meta") or {}).get("versionId")
        action = "created" if "1" in (version, delivered_version) else "updated"
        if notification_service.schedule_write(action, resource_type, resource_id, resource, patient_id_of(resource)):
            await self._counts.bump("announced")
            return action
        return "skipped"

    async def on_delete(self, resource_type: str, resource_id: str, counted: bool = False) -> str:
        if not counted:
            await self._count()
        if resource_type in SILENT_RESOURCE_TYPES:
            return "ignored"
        patient_id = resource_id if resource_type == "Patient" else await self._patient_of_deleted(resource_type, resource_id)
        if notification_service.schedule_write("deleted", resource_type, resource_id, None, patient_id):
            await self._counts.bump("announced")
            return "deleted"
        return "skipped"

    async def _count(self) -> None:
        await self._counts.bump("received")
        self.last_received_at = datetime.now(timezone.utc).isoformat()

    async def _patient_of_deleted(self, resource_type: str, resource_id: str) -> Optional[str]:
        """The patient of a deleted resource, from its last stored version."""
        url = f"{self.hapi.base_url}/{resource_type}/{resource_id}/_history"
        try:
            async with httpx.AsyncClient(timeout=self.hapi.timeout) as client:
                response = await client.get(url, params={"_count": 3})
                response.raise_for_status()
                for entry in response.json().get("entry") or []:
                    patient_id = patient_id_of(entry.get("resource"))
                    if patient_id:
                        return patient_id
        except Exception as exc:  # noqa: BLE001 — the delete is still announced
            logger.debug("No history for deleted %s/%s: %s", resource_type, resource_id, exc)
        return None

    # --- status -------------------------------------------------------------

    async def status(self) -> Dict[str, Any]:
        report: Dict[str, Any] = {
            "enabled": self.enabled,
            "state": self.state,
            "detail": self.detail,
            "subscription_id": SUBSCRIPTION_ID,
            "endpoint": self.endpoint,
            "criteria": self.criteria,
            "received": await self._counts.get("received"),
            "announced": await self._counts.get("announced"),
            "duplicates_dropped_by_this_worker": notification_service.duplicates_dropped,
            "last_received_at_by_this_worker": self.last_received_at,
            "hapi_status": None,
        }
        if self.enabled:
            try:
                stored = await self.hapi.read("Subscription", SUBSCRIPTION_ID)
                report["hapi_status"] = stored.get("status")
            except Exception as exc:  # noqa: BLE001
                report["hapi_status"] = f"unavailable: {exc}"
        return report


bridge = HapiSubscriptionBridge()

router = APIRouter(prefix="/api/fhir-subscriptions", tags=["FHIR subscriptions"])


def _outcome(status_code: int, severity: str, text: str) -> Response:
    body = {
        "resourceType": "OperationOutcome",
        "issue": [{"severity": severity, "code": "informational" if severity == "information" else "security",
                   "diagnostics": text}],
    }
    return Response(content=json.dumps(body), status_code=status_code, media_type="application/fhir+json")


def _reject(request: Request) -> Optional[Response]:
    if not bridge.enabled:
        return _outcome(404, "error", "FHIR subscription bridge disabled")
    if not bridge.authorized(request):
        logger.warning("Subscription notification without a valid %s from %s", HEADER_NAME, request.client)
        return _outcome(401, "error", f"missing or wrong {HEADER_NAME}")
    return None


@router.put("/notify/{resource_type}/{resource_id}", include_in_schema=False)
@router.post("/notify/{resource_type}/{resource_id}", include_in_schema=False)
async def notify_write(resource_type: str, resource_id: str, request: Request):
    """HAPI's REST-hook delivery for a created or updated resource."""
    rejected = _reject(request)
    if rejected:
        return rejected
    try:
        outcome = await bridge.on_write(resource_type, resource_id, await _delivered_version(request))
    except FHIRClientError as exc:
        return _outcome(503, "error", f"could not read {resource_type}/{resource_id}: {exc}")
    return _outcome(200, "information", outcome)


async def _delivered_version(request: Request) -> Optional[str]:
    """`meta.versionId` of the payload HAPI delivered, if it sent one."""
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 — no or malformed payload: just re-read
        return None
    meta = body.get("meta") if isinstance(body, dict) else None
    version = meta.get("versionId") if isinstance(meta, dict) else None
    return str(version) if version is not None else None


@router.post("/notify/{resource_type}", include_in_schema=False)
async def notify_create(resource_type: str, request: Request):
    """HAPI's delivery when it posts a new resource (id in the body)."""
    rejected = _reject(request)
    if rejected:
        return rejected
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = None
    resource_id = body.get("id") if isinstance(body, dict) else None
    if not resource_id:
        return _outcome(400, "error", "no resource id in the notification")
    try:
        outcome = await bridge.on_write(resource_type, str(resource_id), await _delivered_version(request))
    except FHIRClientError as exc:
        return _outcome(503, "error", f"could not read {resource_type}/{resource_id}: {exc}")
    return _outcome(200, "information", outcome)


@router.delete("/notify/{resource_type}/{resource_id}", include_in_schema=False)
async def notify_delete(resource_type: str, resource_id: str, request: Request):
    rejected = _reject(request)
    if rejected:
        return rejected
    return _outcome(200, "information", await bridge.on_delete(resource_type, resource_id))


@router.get("/status")
async def subscription_status():
    """Whether HAPI is feeding live updates to the backend, and how many arrived."""
    return await bridge.status()
