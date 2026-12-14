"""The seed file and the wizard's starter templates must describe the same
services, in the shape VisualServiceProvider evaluates.

The old seed used `{"field": ..., "operator": "not_within"}` — a shape no
evaluator ever read — so even with a PlanDefinition the examples could not
fire. This parses the SQL literals and the JS module (it is data, so a
JSON-ish extraction is enough) and checks both against the provider's
vocabulary.
"""
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[4]
SEED = REPO / "postgres-init" / "07_cds_visual_builder_seed.sql"
TEMPLATES = REPO / "frontend" / "src" / "modules" / "cds-studio" / "components" / "builder" / "starterTemplates.js"

# Vocabulary of backend/api/cds_studio/visual_service_provider.py
DATA_SOURCES = {"patient.age", "patient.gender", "conditions", "medications", "allergies",
                "lab.value", "vital.value", "encounter.lastDate", "screening.gap"}
NEEDS_CATALOG = {"lab.value", "vital.value", "screening.gap"}
# What the builder offers per data type (frontend/src/modules/cds-studio/types/serviceTypes.js,
# CONDITION_OPERATORS). A seed row using any other operator renders with an
# empty Operator box when opened in the wizard, which is how "contains" on
# the problem list was caught (2026-12-13).
CODE_OPERATORS = {"==", "!=", "exists", "notExists", "in", "notIn"}
DATE_OPERATORS = {">", "<", ">=", "<=", "withinDays", "olderThanDays"}
CODE_SOURCES = {"conditions", "medications", "allergies"}
DATE_SOURCES = {"encounter.lastDate", "screening.gap"}
OPERATORS = {"==", "!=", ">", "<", ">=", "<=", "contains", "not_contains", "startsWith", "endsWith",
             "exists", "notExists", "in", "notIn", "withinDays", "olderThanDays"}


def _seed_services():
    sql = SEED.read_text()
    ids = re.findall(r"^\s*'([a-z0-9-]+)',\n\s*'[^']+',\n\s*'[^']*',\n\s*'[a-z-]+',", sql, re.M)
    conditions = [json.loads(m) for m in re.findall(r"'(\[\{\"type\": \"group\".*?\}\])'::jsonb", sql, re.S)]
    statuses = re.findall(r"^\s*'(ACTIVE|DRAFT|INACTIVE)', \d+, 'system'", sql, re.M)
    assert len(ids) == len(conditions) == len(statuses) > 0, (ids, len(conditions), statuses)
    return dict(zip(ids, conditions)), statuses


def _template_ids():
    js = TEMPLATES.read_text()
    return re.findall(r"^\s+service_id: '([a-z0-9-]+)',", js, re.M)


def _walk(node):
    if node.get("type") == "group":
        assert node["operator"] in {"AND", "OR", "NOT"}
        assert node["conditions"], "empty group never fires"
        for child in node["conditions"]:
            yield from _walk(child)
    else:
        yield node


def test_seed_conditions_use_the_provider_vocabulary():
    services, statuses = _seed_services()
    assert set(statuses) == {"ACTIVE"}
    for service_id, tree in services.items():
        for cond in _walk(tree[0]):
            assert cond["dataSource"] in DATA_SOURCES, (service_id, cond)
            assert cond["operator"] in OPERATORS, (service_id, cond)
            if cond["dataSource"] in NEEDS_CATALOG:
                assert cond["catalogSelection"] and cond["catalogSelection"].get("code"), (service_id, cond)


def _rule_template_ids():
    """Templates whose config is a rule document (service_type 'rule-based')."""
    js = TEMPLATES.read_text()
    return re.findall(r"service_id: '([a-z0-9-]+)',\n\s+name: '[^']+',\n\s+description: '[^']+',\n\s+service_type: 'rule-based'", js)


def test_every_seed_has_a_starter_template():
    """Seeds are the visual (condition-tree) services the demo ships with;
    each is also offered as a template. Rule-document templates have no
    seed yet: seeding them needs the Library materialised at startup, which
    is phase 3 of docs/design/CDS_RULE_ENGINE.md."""
    services, _ = _seed_services()
    templates = set(_template_ids())
    rule_templates = set(_rule_template_ids())
    assert set(services) <= templates
    assert templates - set(services) == rule_templates, templates - set(services)


def _leaves(nodes):
    for n in nodes:
        if n.get("type") == "group":
            yield from _leaves(n["conditions"])
        else:
            yield n


def test_seed_operators_are_ones_the_builder_offers():
    services, _ = _seed_services()
    for service_id, conditions in services.items():
        for leaf in _leaves(conditions):
            src, op = leaf["dataSource"], leaf["operator"]
            if src in CODE_SOURCES:
                assert op in CODE_OPERATORS, (service_id, src, op)
            if src in DATE_SOURCES:
                assert op in DATE_OPERATORS, (service_id, src, op)
