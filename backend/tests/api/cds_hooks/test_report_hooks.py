"""
Tests for the draft radiology reporting hooks (report-create, report-view,
report-assist, report-review, report-sign) and the pulmonary nodule example
service. The hooks are hookVersion 0.1.0 proposals in cds-hooks/docs PRs 669-673.
"""
import base64
import uuid

import pytest
from pydantic import ValidationError

from api.cds_hooks.models import (
    CDSHookRequest,
    HookType,
    ReportAssistContext,
    ReportCreateContext,
    ReportReviewContext,
    ReportSignContext,
    ReportViewContext,
)
from api.cds_hooks.registry.registry import ServiceRegistry
from api.cds_hooks.services.builtin import PulmonaryNoduleFollowUpService

REPORT_HOOKS = ["report-create", "report-view", "report-assist", "report-review", "report-sign"]

CATEGORY = [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v2-0074", "code": "RAD"}]}]
PROCEDURE = {"coding": [{"system": "https://loinc.org", "code": "24627-2"}], "text": "CT Chest"}


def context(**extra):
    base = {
        "userId": "Practitioner/123",
        "patientId": "p1",
        "category": CATEGORY,
        "status": "preliminary",
        "procedure": PROCEDURE,
    }
    base.update(extra)
    return base


def report(conclusion="", recommendations=None, findings=""):
    r = {"resourceType": "DiagnosticReport", "id": "r1", "conclusion": conclusion}
    if recommendations:
        r["conclusionCode"] = [{"text": recommendations}]
    if findings:
        r["presentedForm"] = [{
            "contentType": "text/plain",
            "data": base64.b64encode(findings.encode()).decode(),
        }]
    return r


# ---------------------------------------------------------------------
# Hook types and request validation
# ---------------------------------------------------------------------

@pytest.mark.parametrize("hook", REPORT_HOOKS)
def test_hook_type_exists_and_request_accepts_codeable_concept_context(hook):
    assert HookType(hook).value == hook
    req = CDSHookRequest(hook=hook, hookInstance=str(uuid.uuid4()), context=context(reportId="r1"))
    assert req.hook == HookType(hook)
    assert req.context["category"] == CATEGORY


def test_create_context_requires_status_and_category():
    ReportCreateContext(**context())
    for missing in ("userId", "patientId", "category", "status"):
        bad = context()
        del bad[missing]
        with pytest.raises(ValidationError):
            ReportCreateContext(**bad)


@pytest.mark.parametrize("model", [ReportViewContext, ReportReviewContext, ReportSignContext])
def test_view_review_sign_require_report_id(model):
    model(**context(reportId="r1"))
    with pytest.raises(ValidationError):
        model(**context())


def test_assist_context_report_id_and_status_optional():
    ReportAssistContext(userId="Practitioner/1", patientId="p1", category=CATEGORY)
    with pytest.raises(ValidationError):
        ReportAssistContext(userId="Practitioner/1", patientId="p1")


# ---------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------

def test_example_service_is_discoverable_on_report_assist():
    registry = ServiceRegistry()
    registry.register(PulmonaryNoduleFollowUpService())
    services = registry.get_discovery_response()["services"]
    entry = next(s for s in services if s["id"] == "pulmonary-nodule-followup-example")
    assert entry["hook"] == "report-assist"
    assert "educational example" in entry["title"].lower()
    only_assist = registry.get_discovery_response(HookType.REPORT_ASSIST)["services"]
    assert [s["id"] for s in only_assist] == ["pulmonary-nodule-followup-example"]
    assert registry.get_discovery_response(HookType.REPORT_REVIEW)["services"] == []
    assert registry.get_discovery_response(HookType.REPORT_SIGN)["services"] == []


# ---------------------------------------------------------------------
# Example service card logic
# ---------------------------------------------------------------------

@pytest.fixture
def service():
    return PulmonaryNoduleFollowUpService()


async def cards_for(service, **kwargs):
    ctx = context(reportId="r1")
    return await service.execute(ctx, {"report": report(**kwargs)})


@pytest.mark.asyncio
async def test_card_when_nodule_without_follow_up(service):
    ctx = context(reportId="r1")
    prefetch = {"report": report(findings="A 6 mm pulmonary nodule in the right upper lobe.",
                                 conclusion="Pulmonary nodule.")}
    assert await service.should_execute(ctx, prefetch)
    cards = await service.execute(ctx, prefetch)
    assert len(cards) == 1
    assert cards[0].indicator.value == "info"
    assert "may mention" in cards[0].summary
    assert "educational example" in cards[0].source.label
    assert cards[0].source.url is None


# Example sentences covering both directions.

SHOULD_CARD = [
    {"conclusion": "6 mm nodule in the right upper lobe."},
    {"conclusion": "Stable nodule in the RLL."},
    {"conclusion": "No pleural effusion, 6 mm nodule in the lingula."},
    {"conclusion": "A 4 mm nodule."},
    # a later positive mention in the same sentence
    {"conclusion": "No thyroid nodule, but a 6 mm pulmonary nodule is present."},
    {"conclusion": "Thyroid nodule and a 6 mm pulmonary nodule."},
    # "no change" means it is still there
    {"conclusion": "No change in the 6 mm pulmonary nodule."},
    # follow-up wording about something else does not address the nodule
    {"conclusion": "Pulmonary nodule in the right lower lobe. Recommend ultrasound for the thyroid."},
    {"conclusion": "Pulmonary nodule. Recommend ortho follow-up for rib fracture."},
    {"conclusion": "Pulmonary nodule.", "recommendations": "Recommendations:"},
    # "not seen on the prior study" means new, not absent
    {"conclusion": "A 6 mm pulmonary nodule is not seen on the prior study."},
    {"conclusion": "A 6 mm lung nodule not seen previously."},
    {"conclusion": "A 6 mm pulmonary nodule is not seen on the most recent prior."},
    {"conclusion": "A 6 mm pulmonary nodule is not seen on the 2023 CT."},
    {"conclusion": "6 mm lung nodule not present on prior."},
    {"conclusion": "6 mm lung nodule not identified on prior."},
    # a numbered impression whose follow-up is about something else
    {"conclusion": "1. 6 mm pulmonary nodule. 2. Recommend ultrasound for the thyroid."},
    # a decimal size at a line start is not a list number
    {"conclusion": "1.5 cm nodule in the right upper lobe."},
]

SHOULD_NOT_CARD = [
    # no nodule, or a negated one
    {"conclusion": "Clear lungs.", "findings": "No focal abnormality."},
    {"conclusion": "No pulmonary nodule."},
    {"conclusion": "Negative for lung nodule."},
    {"conclusion": "Lungs clear without nodule."},
    {"conclusion": "Resolved prior pulmonary nodule."},
    {"conclusion": "The previously described pulmonary nodule is not seen on the most recent CT and has resolved."},
    {"conclusion": "No consolidation, effusion, or pulmonary nodule."},
    {"conclusion": "Pulmonary nodules are absent."},
    {"conclusion": "Pulmonary nodule not present."},
    {"conclusion": "Lung nodule is not seen."},
    # another organ
    {"conclusion": "A 6 mm thyroid nodule."},
    {"conclusion": "Thyroid nodule, lungs clear."},
    # follow-up wording about the nodule, including an explicit decision for none
    {"conclusion": "Lung nodule. Recommend follow-up CT."},
    {"conclusion": "Lung nodule.", "recommendations": "Follow up per Fleischner guidance."},
    {"conclusion": "Lung nodule. Fleischner guidance applies."},
    {"conclusion": "Pulmonary nodule. No follow-up is required."},
    {"conclusion": "Pulmonary nodule. Follow-up is not required."},
    {"conclusion": "Pulmonary nodule.", "recommendations": "No follow-up needed."},
    # numbered impressions: list numbers do not split a sentence from its follow-up
    {"conclusion": "1. There is a 7 mm solid nodule in the right upper lobe. 2. Recommend follow-up CT in 3 months."},
    {"conclusion": "1) Pulmonary nodule.\n2) Recommend follow-up CT."},
    # two spaces after the sentence, and a new indented line
    {"conclusion": "1. There is a 7 mm solid nodule in the right upper lobe.  2. Recommend follow-up CT in 3 months."},
    {"conclusion": "1. There is a 7 mm solid nodule in the right upper lobe.\n  2. Recommend follow-up CT in 3 months."},
]


@pytest.mark.asyncio
@pytest.mark.parametrize("kwargs", SHOULD_CARD)
async def test_card_for_nodule_phrasings(service, kwargs):
    assert len(await cards_for(service, **kwargs)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("kwargs", SHOULD_NOT_CARD)
async def test_no_card_for_negated_other_organ_or_addressed(service, kwargs):
    assert await cards_for(service, **kwargs) == []


@pytest.mark.asyncio
async def test_html_presented_form_is_stripped_and_latin1_is_decoded(service):
    html_report = {
        "conclusion": "",
        "presentedForm": [{
            "contentType": "text/html",
            "data": base64.b64encode(
                b"<p class='no-follow-up'>Pulmonary nodule, 5 mm. Caf\xe9 note.</p>"
            ).decode(),
        }],
    }
    cards = await service.execute(context(reportId="r1"), {"report": html_report})
    assert len(cards) == 1


@pytest.mark.asyncio
async def test_no_card_without_report_and_not_run_for_other_categories(service):
    assert await service.execute(context(reportId="r1"), {}) == []
    lab = context(category=[{"coding": [{"code": "LAB"}]}])
    assert not await service.should_execute(lab, {})
    assert await service.should_execute(context(category="RAD"), {})
