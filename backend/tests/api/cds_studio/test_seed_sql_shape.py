"""The seed file and the wizard's starter templates must describe the same
services, as rule_version 2 documents the compiler accepts.

The seed SQL is generated from the template module (same six services, same
documents); this parses the SQL literals and the JS module (it is data, so a
JSON-ish extraction is enough) and checks both against the rule model and
the compiler, so a template a learner can pick is one that fires on the
demo data and a seeded row is one the Studio can open.
"""
import json
import re
from pathlib import Path

import pytest

from api.cds_studio.rule_compiler import compile_rule
from api.cds_studio.rule_legacy import _card
from api.cds_studio.rule_model import RuleDocument, is_rule_document

REPO = Path(__file__).resolve().parents[4]
SEED = REPO / "postgres-init" / "07_cds_visual_builder_seed.sql"
TEMPLATES = REPO / "frontend" / "src" / "modules" / "cds-studio" / "components" / "builder" / "starterTemplates.js"


def _seed_rows():
    sql = SEED.read_text()
    ids = re.findall(r"^\s*'([a-z0-9-]+)',\n\s*'[^']+',\n\s*'[^']*',\n\s*'([a-z-]+)',", sql, re.M)
    # per INSERT: conditions, card_config, display_config, prefetch_config
    literals = [[json.loads(m.replace("''", "'")) for m in re.findall(r"'(\{.*?\})'::jsonb", block, re.S)]
                for block in sql.split("INSERT INTO")[1:]]
    rules = [lits[0] for lits in literals]
    cards = [lits[1] for lits in literals]
    statuses = re.findall(r"^\s*'(ACTIVE|DRAFT|INACTIVE)', \d+, 'system'", sql, re.M)
    assert len(ids) == len(rules) == len(cards) == len(statuses) > 0, (ids, len(rules), len(cards), statuses)
    return [{"service_id": sid, "service_type": stype, "rule": rule, "card": card, "status": status}
            for (sid, stype), rule, card, status in zip(ids, rules, cards, statuses)]


def _template_ids():
    js = TEMPLATES.read_text()
    return re.findall(r"^\s+service_id: '([a-z0-9-]+)',", js, re.M)


def test_every_seed_is_an_active_rule_document_that_compiles_cleanly():
    rows = _seed_rows()
    for row in rows:
        assert row["service_type"] == "rule-based", row["service_id"]
        assert row["status"] == "ACTIVE", row["service_id"]
        assert is_rule_document(row["rule"]), row["service_id"]
        doc = RuleDocument.model_validate({**row["rule"], "card": _card(row["card"])})
        compiled = compile_rule(doc, service_id=row["service_id"])
        # an uncoded set ("every encounter", "every active order") is deliberate in two seeds
        assert all("no code filter" in w for w in compiled.warnings), (row["service_id"], compiled.warnings)
        assert "define Applicability:" in compiled.cql


def test_seed_sets_name_codes_so_the_rule_fires_on_demo_data():
    """A set without codes reads every record of its kind; the compiler warns,
    and the warning check above catches it. This pins the stronger rule for
    seeds: every coded set carries a system and a code."""
    for row in _seed_rows():
        for name, ev in row["rule"]["sets"].items():
            codes = ev.get("codes")
            if codes and codes.get("codes"):
                for c in codes["codes"]:
                    assert c.get("system") and c.get("code"), (row["service_id"], name, c)


def test_seed_and_starter_templates_name_the_same_services():
    assert sorted(r["service_id"] for r in _seed_rows()) == sorted(_template_ids())


@pytest.mark.parametrize("field", ["summary", "indicator"])
def test_seed_cards_carry_what_a_card_needs(field):
    for row in _seed_rows():
        assert row["card"].get(field), (row["service_id"], field)
