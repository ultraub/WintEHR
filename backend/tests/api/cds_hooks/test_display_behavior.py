"""The Studio's display configuration reaches the chart whole (not just the mode)."""
from api.cds_hooks.service import display_behavior_from_config


def test_every_wizard_setting_crosses_to_the_chart_shape():
    cfg = {"presentationMode": "modal", "acknowledgmentRequired": True, "reasonRequired": True,
           "overrideReasons": [{"code": "na", "display": "Not applicable"}], "allowSnooze": True, "snoozeDurations": [60, 240],
           "autoHide": False, "hideDelay": 5000}
    assert display_behavior_from_config(cfg) == {
        "defaultMode": "modal",
        "acknowledgment": {"required": True, "reasonRequired": True, "reasons": [{"code": "na", "display": "Not applicable"}]},
        "snooze": {"enabled": True, "durations": [60, 240]},
        "autoHide": False, "hideDelay": 5000,
    }


def test_defaults_when_the_wizard_set_only_a_mode():
    out = display_behavior_from_config({"presentationMode": "inline"})
    assert out["defaultMode"] == "inline" and out["acknowledgment"] == {"required": False, "reasonRequired": False, "reasons": []}
    assert out["snooze"] == {"enabled": False, "durations": []}


def test_no_mode_means_no_behaviour():
    assert display_behavior_from_config({}) is None and display_behavior_from_config(None) is None
