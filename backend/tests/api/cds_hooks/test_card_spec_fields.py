"""Card fields the CDS Hooks 2.0 spec defines that the models used to drop or reject.

- Source.topic is a Coding. A spec-shaped card from an external service used
  to fail validation, so the remote provider degraded it to no cards.
- Action.resourceId names what a delete action removes. It used to be
  dropped silently. CDS Hooks 2.0 makes it one string; several deletions are
  several actions, so an older service's list is split into actions.
- order-select draftOrders is a Bundle (an object), not a list.
"""

import pytest
from pydantic import ValidationError

from api.cds_hooks.models import AcceptedSuggestion, Action, ActionType, Card, CDSHookResponse, Coding, OrderSelectContext, Source, Suggestion

SPEC_CARD = {
    "uuid": "4e0a3a1e-3283-4575-ab82-028d55fe2719",
    "summary": "Synthetic teaching reminder",
    "indicator": "info",
    "source": {
        "label": "Teaching service",
        "topic": {"system": "http://example.org/topics", "code": "teaching-example", "display": "Teaching"},
    },
    "suggestions": [{
        "label": "Remove this draft",
        "uuid": "b5d1d4c2-5a5e-4b8a-9c39-8a3c0d0d4b11",
        "actions": [{
            "type": "delete",
            "description": "Remove the draft order",
            "resourceId": "MedicationRequest/smart-MedicationRequest-103",
        }],
    }],
    "selectionBehavior": "at-most-one",
}


def test_spec_card_with_a_coding_topic_validates():
    card = Card(**SPEC_CARD)
    assert isinstance(card.source.topic, Coding)
    assert card.source.topic.code == "teaching-example"


def test_coding_topic_survives_the_response_round_trip():
    out = CDSHookResponse(cards=[Card(**SPEC_CARD)]).model_dump(exclude_none=True)
    assert out["cards"][0]["source"]["topic"] == SPEC_CARD["source"]["topic"]


def test_a_string_topic_still_validates_for_older_services():
    assert Source(label="Legacy", topic="legacy-topic").topic == "legacy-topic"


def test_delete_action_keeps_resource_id():
    card = Card(**SPEC_CARD)
    action = card.suggestions[0].actions[0]
    assert action.resourceId == "MedicationRequest/smart-MedicationRequest-103"
    dumped = CDSHookResponse(cards=[card]).model_dump(exclude_none=True)
    assert dumped["cards"][0]["suggestions"][0]["actions"][0]["resourceId"] == (
        "MedicationRequest/smart-MedicationRequest-103"
    )


def test_resource_id_goes_out_as_a_string_never_a_list():
    out = Action(type="delete", resourceId="ServiceRequest/1").model_dump(exclude_none=True)
    assert out["resourceId"] == "ServiceRequest/1"
    assert isinstance(out["resourceId"], str)


def test_resource_id_must_be_a_string():
    with pytest.raises(ValidationError):
        Action(type="delete", resourceId=[{"reference": "ServiceRequest/1"}])
    with pytest.raises(ValidationError):
        Action(type="delete", resourceId=["ServiceRequest/1"])     # a bare Action takes one string


def test_an_older_services_list_becomes_one_action_per_reference():
    suggestion = Suggestion(label="Remove both", actions=[
        {"type": "delete", "resourceId": ["ServiceRequest/1", "ServiceRequest/2"], "description": "Remove"},
        {"type": "create", "resource": {"resourceType": "Task"}},
    ])
    assert [(a.type.value, a.resourceId) for a in suggestion.actions] == [
        ("delete", "ServiceRequest/1"), ("delete", "ServiceRequest/2"), ("create", None),
    ]
    assert suggestion.actions[1].description == "Remove"
    dumped = suggestion.model_dump(exclude_none=True)
    assert all(not isinstance(a.get("resourceId"), list) for a in dumped["actions"])


def test_a_one_item_list_from_an_older_service_becomes_that_string():
    card = Card(**{**SPEC_CARD, "suggestions": [{"label": "x", "actions": [
        {"type": "delete", "resourceId": ["MedicationRequest/draft-1"]}]}]})
    assert card.suggestions[0].actions[0].resourceId == "MedicationRequest/draft-1"


def test_a_delete_with_an_empty_list_is_refused():
    """A delete with no target must not survive as a targetless delete."""
    with pytest.raises(ValidationError):
        Suggestion(label="x", actions=[{"type": "delete", "resourceId": []}])


@pytest.mark.parametrize("refs", [[None], [""], ["  "], ["MedicationRequest/1", ""]])
def test_a_delete_list_with_a_blank_entry_is_refused(refs):
    with pytest.raises(ValidationError):
        Suggestion(label="x", actions=[{"type": "delete", "resourceId": refs}])


def test_feedback_actions_accept_an_older_list_like_suggestions_do():
    accepted = AcceptedSuggestion(id="s1", actions=[
        {"type": "delete", "resourceId": ["ServiceRequest/1", "ServiceRequest/2"]}])
    assert [a.resourceId for a in accepted.actions] == ["ServiceRequest/1", "ServiceRequest/2"]


@pytest.mark.parametrize("topic", [{}, {"display": "Teaching"}, {"code": "x"}, {"system": "http://example.org"}])
def test_an_incomplete_coding_topic_is_refused(topic):
    with pytest.raises(ValidationError):
        Source(label="x", topic=topic)


def test_only_deletes_are_split_by_resource_id():
    """One create carrying a list stays one create, never two."""
    suggestion = Suggestion(label="x", actions=[
        {"type": "create", "resource": {"resourceType": "Task"}, "resourceId": ["Task/1", "Task/2"]},
        {"type": "update", "resource": {"resourceType": "Task", "id": "9"}, "resourceId": ["Task/3", "Task/4"]},
    ])
    assert [a.type.value for a in suggestion.actions] == ["create", "update"]
    assert all(a.resourceId is None for a in suggestion.actions)


def test_a_delete_list_is_split_for_the_enum_type_too():
    suggestion = Suggestion(label="x", actions=[
        {"type": ActionType.DELETE, "resourceId": ["ServiceRequest/1", "ServiceRequest/2"]}])
    assert [a.resourceId for a in suggestion.actions] == ["ServiceRequest/1", "ServiceRequest/2"]


def test_order_select_draft_orders_is_a_bundle():
    bundle = {"resourceType": "Bundle", "type": "collection", "entry": []}
    ctx = OrderSelectContext(patientId="p", userId="u", selections=["MedicationRequest/1"], draftOrders=bundle)
    assert ctx.draftOrders["resourceType"] == "Bundle"
    with pytest.raises(ValidationError):
        OrderSelectContext(patientId="p", userId="u", draftOrders=[{"resourceType": "MedicationRequest"}])
