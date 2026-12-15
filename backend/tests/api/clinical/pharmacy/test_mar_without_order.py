"""An administration with no order still appears on the MAR (B20).

Synthea writes MedicationAdministration resources without a `request`
reference. `MAREntry.medication_request_id` was a required string, so one
such resource made `GET /api/clinical/pharmacy/mar/{patient}` a 500 for the
patient. Seen live on prod; the mocked suite never fed the model a None.
"""
import pytest

from api.clinical.pharmacy.service import PharmacyService


class _HAPI:
    def __init__(self, bundle):
        self.bundle = bundle

    async def search(self, resource_type, params):
        assert resource_type == "MedicationAdministration"
        return self.bundle


def _admin(aid, request=None):
    r = {
        "resourceType": "MedicationAdministration",
        "id": aid,
        "status": "completed",
        "medicationCodeableConcept": {"text": "Influenza vaccine"},
        "effectiveDateTime": "2026-12-01T10:00:00Z",
    }
    if request:
        r["request"] = {"reference": request}
    return r


@pytest.mark.asyncio
async def test_administration_without_an_order_is_listed_with_no_order_id():
    bundle = {"entry": [
        {"resource": _admin("a1")},
        {"resource": _admin("a2", request="MedicationRequest/mr-1")},
    ]}
    svc = PharmacyService.__new__(PharmacyService)
    svc.hapi = _HAPI(bundle)
    entries = await svc.get_medication_administration_record("p1")
    assert [(e.administration_id, e.medication_request_id) for e in entries] == [
        ("a1", None), ("a2", "mr-1"),
    ]
