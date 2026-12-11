"""HAPI's REST-hook deliveries become live updates, once per stored version.

Writes made directly to HAPI (the Vite dev proxy, the OMOP worker, scripts)
never passed the proxy or HAPIFHIRClient, so open screens missed them. HAPI
now calls the bridge; the bridge trusts the call for type and id only and
re-reads the resource; and a write that the backend itself announced is not
announced a second time.
"""

from __future__ import annotations

import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.fhir import hapi_subscription as hs
from api.websocket import fhir_notifications
from api.websocket.fhir_notifications import FHIRNotificationService, dedupe_key
from api.websocket.once import OnceStore
from services.hapi_fhir_client import FHIRClientError

CONDITION = {
    "resourceType": "Condition", "id": "c1",
    "meta": {"versionId": "2"},
    "subject": {"reference": "Patient/p1"},
}


class FakeHapi:
    base_url = "http://hapi/fhir"
    timeout = 5

    def __init__(self):
        self.resources = {("Condition", "c1"): CONDITION}
        self.updates = []

    async def read(self, resource_type, resource_id):
        try:
            return self.resources[(resource_type, resource_id)]
        except KeyError:
            raise FHIRClientError("gone", status_code=404)

    async def update(self, resource_type, resource_id, resource):
        self.updates.append((resource_type, resource_id, resource))
        return {**resource, "status": "active"}


@pytest.fixture
def bridge(monkeypatch):
    b = hs.HapiSubscriptionBridge(hapi=FakeHapi())
    b.enabled, b.secret = True, "s3cret"
    b._counts = hs.Counters("test:", redis_url="")
    monkeypatch.setattr(hs, "bridge", b)
    sent = []
    monkeypatch.setattr(
        hs.notification_service, "schedule_write",
        lambda action, rt, rid, data=None, patient_id=None: sent.append((action, rt, rid, patient_id)) or True,
    )
    monkeypatch.setattr(b, "_patient_of_deleted", _history_patient)
    b.sent = sent
    return b


async def _history_patient(resource_type, resource_id):
    return "p-from-history"


@pytest.fixture
def client(bridge):
    app = FastAPI()
    app.include_router(hs.router)
    return TestClient(app)


AUTH = {hs.HEADER_NAME: "s3cret"}


def test_delivery_needs_the_shared_secret(client, bridge):
    assert client.put("/api/fhir-subscriptions/notify/Condition/c1", json=CONDITION).status_code == 401
    assert client.put("/api/fhir-subscriptions/notify/Condition/c1", json=CONDITION,
                      headers={hs.HEADER_NAME: "wrong"}).status_code == 401
    assert bridge.sent == []


def test_write_is_reread_from_hapi_and_announced(client, bridge):
    forged = {**CONDITION, "subject": {"reference": "Patient/someone-else"}}
    r = client.put("/api/fhir-subscriptions/notify/Condition/c1", json=forged, headers=AUTH)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/fhir+json")
    assert bridge.sent == [("updated", "Condition", "c1", "p1")]  # HAPI's copy, not the payload
    status = client.get("/api/fhir-subscriptions/status").json()
    assert (status["received"], status["announced"]) == (1, 1)


def test_first_version_is_a_create(client, bridge):
    bridge.hapi.resources[("Condition", "c1")] = {**CONDITION, "meta": {"versionId": "1"}}
    client.put("/api/fhir-subscriptions/notify/Condition/c1", json=CONDITION, headers=AUTH)
    assert bridge.sent[0][0] == "created"


def test_create_delivered_after_an_update_is_still_a_create(client, bridge):
    # HAPI delivered v1 a few seconds late; HAPI now holds v2. New item, current content.
    delivered = {**CONDITION, "meta": {"versionId": "1"}}
    client.put("/api/fhir-subscriptions/notify/Condition/c1", json=delivered, headers=AUTH)
    assert bridge.sent == [("created", "Condition", "c1", "p1")]


def test_delete_names_the_patient_from_history(client, bridge):
    r = client.delete("/api/fhir-subscriptions/notify/Condition/c1", headers=AUTH)
    assert r.status_code == 200
    assert bridge.sent == [("deleted", "Condition", "c1", "p-from-history")]


def test_write_of_a_resource_already_gone_is_a_delete(client, bridge):
    client.put("/api/fhir-subscriptions/notify/Condition/missing", json=CONDITION, headers=AUTH)
    assert bridge.sent == [("deleted", "Condition", "missing", "p-from-history")]


def test_silent_types_are_ignored(client, bridge):
    r = client.put("/api/fhir-subscriptions/notify/AuditEvent/a1", json={}, headers=AUTH)
    assert r.status_code == 200 and bridge.sent == []


def test_status_reports_counts_without_the_secret(client, bridge):
    body = client.get("/api/fhir-subscriptions/status").json()
    assert body["subscription_id"] == hs.SUBSCRIPTION_ID
    assert "s3cret" not in str(body)
    assert body["received"] == 0


def test_desired_subscription_shape():
    s = hs.desired_subscription("http://b/notify", "tok")
    assert s["id"] == hs.SUBSCRIPTION_ID and s["criteria"] == "[*]"
    assert s["channel"] == {
        "extension": [{"url": hs.SEND_DELETES_EXTENSION, "valueBoolean": True}],  # on the channel
        "type": "rest-hook", "endpoint": "http://b/notify", "payload": "application/fhir+json",
        "header": [f"{hs.HEADER_NAME}: tok"],
    }


def test_register_puts_the_subscription_when_hapi_lacks_it(bridge):
    asyncio.run(bridge.register())
    assert bridge.hapi.updates[0][:2] == ("Subscription", hs.SUBSCRIPTION_ID)
    assert bridge.state == "registered"


def test_register_leaves_a_matching_subscription_alone(bridge):
    wanted = hs.desired_subscription(bridge.endpoint, bridge.secret)
    bridge.hapi.resources[("Subscription", hs.SUBSCRIPTION_ID)] = {
        **wanted, "status": "active", "meta": {"versionId": "3"},
        "channel": {**wanted["channel"],  # HAPI adds its own bits
                    "extension": [*wanted["channel"]["extension"], {"url": "x"}]},
    }
    asyncio.run(bridge.register())
    assert bridge.hapi.updates == [] and bridge.state == "registered"


def test_register_rewrites_a_subscription_hapi_switched_off(bridge):
    wanted = hs.desired_subscription(bridge.endpoint, bridge.secret)
    bridge.hapi.resources[("Subscription", hs.SUBSCRIPTION_ID)] = {**wanted, "status": "error"}
    asyncio.run(bridge.register())
    assert len(bridge.hapi.updates) == 1


def test_register_tolerates_losing_the_startup_race(bridge):
    wanted = hs.desired_subscription(bridge.endpoint, bridge.secret)

    async def conflict(resource_type, resource_id, resource):
        bridge.hapi.resources[("Subscription", resource_id)] = {**wanted, "status": "requested"}
        raise FHIRClientError("conflict", status_code=409)

    bridge.hapi.update = conflict
    asyncio.run(bridge.register())
    assert bridge.state == "registered"


def test_secret_is_stable_across_workers(monkeypatch):
    monkeypatch.delenv("FHIR_SUBSCRIPTION_SECRET", raising=False)
    monkeypatch.setenv("JWT_SECRET_KEY", "k")
    assert hs._secret() == hs._secret() and len(hs._secret()) == 64
    monkeypatch.setenv("FHIR_SUBSCRIPTION_SECRET", "explicit")
    assert hs._secret() == "explicit"


# --- duplicate suppression ------------------------------------------------

def test_dedupe_key_is_per_stored_version():
    assert dedupe_key("updated", "Condition", "c1", CONDITION) == "Condition/c1/v2"
    assert dedupe_key("deleted", "Condition", "c1", None) == "Condition/c1/deleted"
    assert dedupe_key("created", "Condition", "c1", {"resourceType": "Condition"}) is None


def test_same_version_is_broadcast_once(monkeypatch):
    broadcasts = []

    async def record(**kwargs):
        broadcasts.append(kwargs["action"])

    monkeypatch.setattr(fhir_notifications.manager, "broadcast_resource_update", record)
    service = FHIRNotificationService(once=OnceStore(redis_url=""))

    async def run():
        assert service.schedule_write("updated", "Condition", "c1", CONDITION, "p1")  # the proxy
        assert service.schedule_write("updated", "Condition", "c1", CONDITION, "p1")  # HAPI's hook
        unversioned = {"resourceType": "Condition", "id": "c9"}
        service.schedule_write("created", "Condition", "c9", unversioned)
        service.schedule_write("created", "Condition", "c9", unversioned)
        await asyncio.sleep(0.05)

    asyncio.run(run())
    assert broadcasts == ["updated", "created", "created"]
    assert service.duplicates_dropped == 1


def test_once_store_in_memory_expires():
    store = OnceStore(ttl_seconds=0, redis_url="")

    async def run():
        assert await store.first_time("k")
        assert await store.first_time("k")  # ttl 0: expired at once

    asyncio.run(run())


def test_register_rewrites_when_deletes_are_not_requested(bridge):
    wanted = hs.desired_subscription(bridge.endpoint, bridge.secret)
    channel = {k: v for k, v in wanted["channel"].items() if k != "extension"}
    bridge.hapi.resources[("Subscription", hs.SUBSCRIPTION_ID)] = {**wanted, "status": "active", "channel": channel}
    asyncio.run(bridge.register())
    assert len(bridge.hapi.updates) == 1
