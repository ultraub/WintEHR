"""Rule document → CQL: the golden seeds, every block's target, and the two
wintehrdev rules (bounded windows, no `during` on a retrieve alias).

The golden files were live-verified on wintehrdev 2026-12-13: deployed as
twins of the five visual seeds, they agreed on 110/110 patient×service
pairs (docs/design/CDS_RULE_ENGINE.md §8). Regenerate them only after a
deliberate change to the compiler, and re-run the parity check.
"""
import json
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from api.cds_studio.rule_compiler import compile_rule, library_name_for
from api.cds_studio.rule_legacy import from_condition_tree, short_label
from api.cds_studio.rule_model import RuleDocument, is_rule_document

HERE = Path(__file__).parent
GOLDEN = HERE / "golden"
SEED = HERE.parents[3] / "postgres-init" / "07_cds_visual_builder_seed.sql"


def _seeds():
    """(service_id, rule document, card) for every seeded service: the seed
    file holds rule_version 2 documents since phase 3 (previously condition
    trees, converted with rule_legacy)."""
    sql = SEED.read_text()
    ids = re.findall(r"^\s*'([a-z0-9-]+)',\n\s*'[^']+',\n\s*'[^']*',\n\s*'rule-based',", sql, re.M)
    # per INSERT: conditions, card_config, display_config, prefetch_config
    literals = [[json.loads(m.replace("''", "'")) for m in re.findall(r"'(\{.*?\})'::jsonb", block, re.S)]
                for block in sql.split("INSERT INTO")[1:]]
    rules = [lits[0] for lits in literals]
    cards = [lits[1] for lits in literals]
    assert len(ids) == len(rules) == len(cards) == 6, (len(ids), len(rules), len(cards))
    return list(zip(ids, rules, cards))


def _rule(**overrides):
    base = {
        "rule_version": 2,
        "sets": {"A1c": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "4548-4", "display": "HbA1c"}]}}},
        "named": {"Latest A1c": {"select": "latest", "of": "A1c"}},
        "when": {"compare": {"left": "Latest A1c", "op": ">=", "value": 9}},
        "card": {"summary": "High A1c"},
    }
    base.update(overrides)
    return RuleDocument.model_validate(base)


def _defines(cql):
    return {m.group(1): m.group(2) for m in re.finditer(r'^define "?([^":]+)"?: (.*)$', cql, re.M)}


# ---- golden -------------------------------------------------------------------

@pytest.mark.parametrize("sid,rule,card", _seeds(), ids=lambda v: v if isinstance(v, str) else "")
def test_seed_compiles_to_golden_cql(sid, rule, card):
    from api.cds_studio.rule_legacy import _card
    compiled = compile_rule(RuleDocument.model_validate({**rule, "card": _card(card)}), service_id=sid)
    assert all("no code filter" in w for w in compiled.warnings), compiled.warnings  # "every Encounter" is what those seeds mean
    assert compiled.cql == (GOLDEN / f"{sid}.cql").read_text(), f"golden drift for {sid}"


def test_every_golden_file_has_a_seed():
    assert {p.stem for p in GOLDEN.glob("*.cql")} == {sid for sid, _, _ in _seeds()}


# ---- the wintehrdev rules ------------------------------------------------------

@pytest.mark.parametrize("sid,rule,card", _seeds(), ids=lambda v: v if isinstance(v, str) else "")
def test_no_window_uses_the_folded_date_search(sid, rule, card):
    """`during`/`in` on a retrieve alias is folded into a HAPI date search that
    throws ClassCastException on hapi:v8.8.0-1 and $apply hides it (§8)."""
    cql = (GOLDEN / f"{sid}.cql").read_text()
    for line in cql.splitlines():
        if line.startswith("define") and "[" in line:
            assert not re.search(r"\b(during|in)\s+\"[^\"]+ Window\"", line), line
            assert not re.search(r"\bin\s+Interval\[", line), line


def test_window_is_bounded_on_the_kinds_date_path():
    rule = _rule(sets={"Visits": {"kind": "Encounter", "window": {"last": 6, "unit": "months"}}}, named={}, when={"exists": "Visits"})
    d = _defines(compile_rule(rule, service_id="x").cql)
    assert d["Visits Window"] == "Interval[Now() - 6 months, Now()]"
    assert d["Visits"] == (
        '[Encounter] X where X.period.start same or after start of "Visits Window" '
        'and X.period.start same or before end of "Visits Window"'
    )


def test_every_define_the_bridge_needs_is_present():
    cql = compile_rule(_rule(card={"summary": "s", "detail": "d"}), service_id="a1c-high").cql
    assert cql.startswith("library A1cHigh version '0.0.1'\nusing FHIR version '4.0.1'\ninclude FHIRHelpers version '4.0.1' called FHIRHelpers\n")
    d = _defines(cql)
    assert "Applicability" in d and d["CardSummary"] == "'s'" and d["CardDetail"] == "'d'"
    assert "context Patient" in cql


# ---- block table ----------------------------------------------------------------

def test_code_filters_declare_terminology_once_per_system():
    rule = _rule(sets={
        "HTN": {"kind": "Condition", "codes": {"codes": [{"system": "http://snomed.info/sct", "code": "59621000"}, {"system": "http://snomed.info/sct", "code": "38341003"}]}, "status": ["active"]},
        "Statins": {"kind": "MedicationRequest", "codes": {"valueset": "http://example.org/vs/statins"}, "status": ["active"]},
    }, named={}, when={"all": [{"exists": "HTN"}, {"not": {"exists": "Statins"}}]})
    cql = compile_rule(rule, service_id="x").cql
    assert cql.count('codesystem "SNOMED"') == 1
    assert 'code "HTN code 1": \'59621000\' from "SNOMED"' in cql
    assert 'concept "HTN codes": { "HTN code 1", "HTN code 2" }' in cql
    assert 'valueset "Statins ValueSet": \'http://example.org/vs/statins\'' in cql
    d = _defines(cql)
    assert d["HTN"] == '[Condition: "HTN codes"] X where exists (X.clinicalStatus.coding SC where SC.code in { \'active\' })'
    assert d["Statins"] == '[MedicationRequest: "Statins ValueSet"] X where X.status in { \'active\' }'  # no expansion given: retrieve form
    assert d["Check 1"] == 'exists "HTN"' and d["Check 2"] == 'not exists "Statins"'
    assert d["Applicability"] == '"Check 1" and "Check 2"'


def test_latest_selection_gets_value_and_date_and_compare_is_null_safe():
    d = _defines(compile_rule(_rule(), service_id="x").cql)
    assert d["Latest A1c"] == 'Last("A1c" X sort by FHIRHelpers.ToDateTime(effective as FHIR.dateTime))'
    assert d["Latest A1c Value"] == 'FHIRHelpers.ToQuantity("Latest A1c".value as FHIR.Quantity)'
    assert d["Latest A1c Date"] == 'FHIRHelpers.ToDateTime(("Latest A1c".effective as FHIR.dateTime))'
    assert d["Check 1"] == '"Latest A1c Value" is not null and "Latest A1c Value".value >= 9'
    assert d["Applicability"] == '"Check 1"'


def test_compare_with_unit_converts():
    rule = _rule(when={"compare": {"left": "Latest A1c", "op": ">=", "value": 9, "unit": "%"}})
    assert '"Latest A1c Value" >= 9 \'%\'' in _defines(compile_rule(rule, service_id="x").cql)["Check 1"]


def test_blood_pressure_component_reads_the_component_value():
    rule = _rule(sets={"BP": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "85354-9"}]}, "component": {"system": "http://loinc.org", "code": "8480-6", "display": "Systolic"}}},
                 named={"Latest systolic": {"select": "latest", "of": "BP"}},
                 when={"compare": {"left": "Latest systolic", "op": ">", "value": 140}})
    cql = compile_rule(rule, service_id="x").cql
    assert 'code "BP component": \'8480-6\' from "LOINC" display \'Systolic\'' in cql
    assert _defines(cql)["Latest systolic Value"] == (
        'FHIRHelpers.ToQuantity((singleton from ("Latest systolic".component C where C.code ~ "BP component")).value as FHIR.Quantity)'
    )


def test_max_min_count_age_gender_and_groups():
    rule = _rule(named={"Peak A1c": {"select": "max", "of": "A1c"}, "N": {"select": "count", "of": "A1c"}},
                 when={"any": [
                     {"compare": {"left": "Peak A1c", "op": ">", "value": 9.5}},
                     {"all": [{"age": {"op": ">=", "value": 65}}, {"gender": "female"}, {"count": {"of": "A1c", "op": ">=", "value": 2}}]},
                     {"none": [{"exists": "A1c"}]},
                 ]})
    d = _defines(compile_rule(rule, service_id="x").cql)
    assert d["Peak A1c"] == 'Max("A1c" X return FHIRHelpers.ToQuantity(X.value as FHIR.Quantity))'
    assert d["N"] == 'Count("A1c")'
    assert d["Check 1"] == '"Peak A1c" is not null and "Peak A1c".value > 9.5'
    assert d["Check 2"] == 'AgeInYears() >= 65 and Patient.gender = \'female\' and Count("A1c") >= 2'
    assert d["Check 3"] == 'not exists "A1c"'
    assert d["Applicability"] == '"Check 1" or "Check 2" or "Check 3"'


def test_card_placeholders_become_string_concatenation():
    rule = _rule(card={"summary": "A1c {Latest A1c.value}{Latest A1c.unit} on {Latest A1c.date}", "detail": "n={Nope}"})
    d = _defines(compile_rule(rule, service_id="x").cql)
    assert d["CardSummary"] == (
        "'A1c ' + Coalesce(ToString(\"Latest A1c Value\".value), '?') + Coalesce(\"Latest A1c Value\".unit, '') "
        "+ ' on ' + Coalesce(ToString(\"Latest A1c Date\"), '?')"
    )
    assert d["CardDetail"] == "'n=' + '{Nope}'"


def test_draft_orders_set_reads_draft_status_and_warns_on_unfiltered_sets():
    rule = _rule(sets={"Ordered": {"kind": "ServiceRequest", "context": "draft-orders"}, "Meds": {"kind": "MedicationRequest"}},
                 named={}, when={"all": [{"exists": "Ordered"}, {"exists": "Meds"}]})
    compiled = compile_rule(rule, service_id="x", hook_type="order-select")
    d = _defines(compiled.cql)
    assert d["Ordered"] == "[ServiceRequest] X where X.status in { 'draft' }"
    assert d["Meds"] == "[MedicationRequest] X"
    assert compiled.warnings == ["set 'Meds': no code filter, the retrieve reads every MedicationRequest of the patient"]
    assert compiled.data_requirements == [{"type": "ServiceRequest"}, {"type": "MedicationRequest"}]


def test_string_literals_are_escaped():
    cql = compile_rule(_rule(card={"summary": "Patient's A1c"}), service_id="x").cql
    assert _defines(cql)["CardSummary"] == "'Patient\\'s A1c'"


@pytest.mark.parametrize("service_id,expected", [("a1c-poor-control", "A1cPoorControl"), ("9lives", "Rule9lives"), ("", "Rule"), ("x__y z", "XYZ")])
def test_library_name(service_id, expected):
    assert library_name_for(service_id) == expected


# ---- model -----------------------------------------------------------------------

@pytest.mark.parametrize("bad,msg", [
    ({"when": {"exists": "Nope"}}, "unknown set"),
    ({"when": {"compare": {"left": "A1c", "op": ">", "value": 1}}}, "named selection"),
    ({"named": {"Peak": {"select": "max", "of": "Visits"}}, "sets": {"Visits": {"kind": "Encounter"}}, "when": {"exists": "Visits"}}, "Observation set"),
    ({"when": {"all": []}}, "at least one child"),
    ({"when": {"exists": "A1c", "age": {"op": ">", "value": 1}}}, "exactly one block"),
    ({"sets": {"A1c": {"kind": "Observation", "codes": {}}}}, "either"),
    ({"sets": {"A1c": {"kind": "Encounter", "component": {"system": "s", "code": "c"}}}}, "component"),
    ({"sets": {"A1c": {"kind": "Observation", "context": "draft-orders"}}}, "draft-orders"),
])
def test_model_rejects(bad, msg):
    with pytest.raises(ValidationError, match=msg):
        _rule(**bad)


def test_compare_against_a_set_without_a_value_is_refused():
    rule = _rule(sets={"Visits": {"kind": "Encounter"}}, named={"Last visit": {"select": "latest", "of": "Visits"}},
                 when={"compare": {"left": "Last visit", "op": ">", "value": 1}})
    with pytest.raises(ValueError, match="has no value"):
        compile_rule(rule, service_id="x")


def test_is_rule_document():
    assert is_rule_document({"rule_version": 2})
    assert not is_rule_document([{"type": "group"}])
    assert not is_rule_document({"rule_version": 1})


# ---- legacy conversion -------------------------------------------------------------

def _leaf(src, op, value, sel=None):
    return [{"type": "group", "operator": "AND", "conditions": [{"type": "condition", "dataSource": src, "operator": op, "value": value, "catalogSelection": sel}]}]


def test_legacy_sources_map_to_sets():
    conv = from_condition_tree([{"type": "group", "operator": "OR", "conditions": [
        {"type": "condition", "dataSource": "medications", "operator": "==", "value": "", "catalogSelection": {"code": "310798", "display": "Hydrochlorothiazide 25 MG Oral Tablet", "system": "http://www.nlm.nih.gov/research/umls/rxnorm"}},
        {"type": "condition", "dataSource": "allergies", "operator": "notExists", "value": None},
        {"type": "condition", "dataSource": "patient.gender", "operator": "!=", "value": "male"},
        {"type": "condition", "dataSource": "vital.value", "operator": ">", "value": "140", "catalogSelection": {"code": "8480-6", "display": "Systolic blood pressure"}},
        {"type": "condition", "dataSource": "encounter.lastDate", "operator": "withinDays", "value": 30},
    ]}], {"summary": "s", "indicator": "critical", "suggestions": [{"label": "Do it", "actions": [{"type": "create"}]}], "links": [{"label": "L", "url": "http://x"}]})
    assert conv.issues == []
    r = conv.rule
    assert r["sets"]["Hydrochlorothiazide 25 MG Oral Tablet"] == {"kind": "MedicationRequest", "status": ["active"], "codes": {"codes": [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "310798", "display": "Hydrochlorothiazide 25 MG Oral Tablet"}]}}
    assert r["sets"]["Allergies"] == {"kind": "AllergyIntolerance", "status": ["active"]}
    assert r["sets"]["Systolic blood pressure"]["component"]["code"] == "8480-6"
    assert r["sets"]["Encounters"] == {"kind": "Encounter", "window": {"last": 30, "unit": "days"}}
    assert r["when"] == {"any": [
        {"exists": "Hydrochlorothiazide 25 MG Oral Tablet"},
        {"not": {"exists": "Allergies"}},
        {"not": {"gender": "male"}},
        {"compare": {"left": "Latest Systolic blood pressure", "op": ">", "value": 140.0}},
        {"exists": "Encounters"},
    ]}
    assert r["card"]["indicator"] == "critical" and r["card"]["suggestions"][0]["label"] == "Do it" and r["card"]["links"][0]["type"] == "absolute"
    RuleDocument.model_validate(r)


@pytest.mark.parametrize("tree,fragment", [
    (_leaf("conditions", "contains", "hyper"), None),  # `contains` with no code converts to an exists on the raw value
    (_leaf("conditions", ">", "x"), "no set equivalent"),
    (_leaf("lab.value", ">", "9", None), "needs a catalog selection"),
    (_leaf("lab.value", "exists", "9", {"code": "4548-4"}), "not a comparison"),
    (_leaf("patient.age", ">=", "old"), "not a number"),
    (_leaf("screening.gap", "olderThanDays", -3, {"code": "4548-4"}), "must be positive"),
    (_leaf("nope", "==", 1), "unknown data source"),
])
def test_legacy_conversion_reports_what_it_cannot_map(tree, fragment):
    conv = from_condition_tree(tree)
    if fragment is None:
        assert conv.issues == [] and conv.rule is not None
    else:
        assert conv.rule is None and any(fragment in i for i in conv.issues), conv.issues


def test_single_child_groups_collapse():
    conv = from_condition_tree([{"type": "group", "operator": "AND", "conditions": [
        {"type": "group", "operator": "NOT", "conditions": [{"type": "condition", "dataSource": "patient.age", "operator": "<", "value": 18}]},
    ]}])
    assert conv.rule["when"] == {"none": [{"age": {"op": "<", "value": 18}}]}
    d = _defines(compile_rule(RuleDocument.model_validate(conv.rule), service_id="x").cql)
    assert d["Check 1"] == "AgeInYears() < 18" and d["Applicability"] == 'not "Check 1"'


def test_duplicate_labels_get_numbered():
    conv = from_condition_tree([{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "encounter.lastDate", "operator": "withinDays", "value": 30},
        {"type": "condition", "dataSource": "encounter.lastDate", "operator": "olderThanDays", "value": 365},
    ]}])
    assert set(conv.rule["sets"]) == {"Encounters", "Encounters 2"}


@pytest.mark.parametrize("display,expected", [
    ("Hemoglobin A1c/Hemoglobin.total in Blood", "Hemoglobin A1c"),
    ("Essential hypertension (disorder)", "Essential hypertension"),
    ('Say "hi"', "Say hi"),
    ("", "Set"),
    ("A very long medication display name that goes on and on forever", "A very long medication display name"),
])
def test_short_label(display, expected):
    assert short_label(display) == expected


def test_medication_codes_filter_in_the_where_clause_not_the_retrieve():
    """[MedicationRequest: code] makes HAPI's engine fetch every order on the server (7 s on dev);
    the bare retrieve with the code match in the where clause runs in milliseconds. Other kinds keep the coded retrieve."""
    rx = "http://www.nlm.nih.gov/research/umls/rxnorm"
    rule = _rule(sets={
        "ACEi": {"kind": "MedicationRequest", "codes": {"codes": [{"system": rx, "code": "314076"}, {"system": rx, "code": "29046"}]}, "status": ["active"]},
        "One": {"kind": "MedicationStatement", "codes": {"codes": [{"system": rx, "code": "314076"}]}},
        "K": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "2823-3"}]}},
    }, named={}, when={"exists": "ACEi"})
    d = _defines(compile_rule(rule, service_id="x", hook_type="patient-view").cql)
    assert d["ACEi"] == '[MedicationRequest] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "ACEi codes" and X.status in { \'active\' }'
    assert d["One"] == '[MedicationStatement] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "One code"'
    assert d["K"] == '[Observation: "K code"] X'


def test_medication_valueset_is_inlined_from_the_studio_expansion_or_falls_back_to_the_retrieve():
    rx = "http://www.nlm.nih.gov/research/umls/rxnorm"
    rule = _rule(sets={"ACEi": {"kind": "MedicationRequest", "codes": {"valueset": "http://x/ValueSet/acei"}},
                       "Dm": {"kind": "Condition", "codes": {"valueset": "http://x/ValueSet/dm"}}}, named={}, when={"exists": "ACEi"})
    expansion = {"http://x/ValueSet/acei": [{"system": rx, "code": "314076", "display": "lisinopril 10 MG Oral Tablet"}, {"system": rx, "code": "29046"}],
                 "http://x/ValueSet/dm": [{"system": "http://snomed.info/sct", "code": "44054006"}]}
    compiled = compile_rule(rule, service_id="x", hook_type="patient-view", valueset_codes=expansion)
    d = _defines(compiled.cql)
    assert d["ACEi"] == '[MedicationRequest] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "ACEi codes"'
    assert 'code "ACEi code 1": \'314076\' from "RxNorm" display \'lisinopril 10 MG Oral Tablet\'' in compiled.cql
    assert d["Dm"] == '[Condition: "Dm ValueSet"] X'  # other kinds keep the ValueSet retrieve
    assert 'valueset "Dm ValueSet": \'http://x/ValueSet/dm\'' in compiled.cql
    assert compiled.warnings == []
    assert compiled.data_requirements[0] == {"type": "MedicationRequest", "codeFilter": [{"path": "code", "valueSet": "http://x/ValueSet/acei"}]}
    # no expansion known: the retrieve carries the ValueSet (correct, slow) and says so
    compiled = compile_rule(rule, service_id="x", hook_type="patient-view")
    assert _defines(compiled.cql)["ACEi"] == '[MedicationRequest: "ACEi ValueSet"] X'
    assert len(compiled.warnings) == 1 and "reads every MedicationRequest" in compiled.warnings[0]


def test_none_root_with_several_blocks_negates_the_disjunction():
    rule = _rule(named={}, when={"none": [{"age": {"op": "<", "value": 18}}, {"gender": "male"}]})
    d = _defines(compile_rule(rule, service_id="x").cql)
    assert d["Check 1"] == "AgeInYears() < 18" and d["Check 2"] == "Patient.gender = 'male'"
    assert d["Applicability"] == 'not ("Check 1" or "Check 2")'
