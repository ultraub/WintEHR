"""Legacy condition tree → rule document.

The Visual Builder's first vocabulary was nine scalar data sources over a
group tree (a Python evaluator ran it until rule engine phase 3b). Every one of
them is a special case of a rule document, so the compiler can show the
CQL for a rule built today and the seeds can migrate without being
re-authored. What does not map (string operators on a set, `in` on a set)
comes back as an issue, not a guess.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from .rule_model import RULE_VERSION

SNOMED = "http://snomed.info/sct"
LOINC = "http://loinc.org"
RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm"

# Synthea writes blood pressure as one panel with two components.
BP_PANEL = "85354-9"
BP_COMPONENTS = {"8480-6": "Systolic blood pressure", "8462-4": "Diastolic blood pressure"}

_SOURCE_KIND = {
    "conditions": ("Condition", SNOMED, ["active"]),
    "medications": ("MedicationRequest", RXNORM, ["active"]),
    "allergies": ("AllergyIntolerance", SNOMED, ["active"]),
}
_PLAIN_SET_LABEL = {"conditions": "Active conditions", "medications": "Active medications", "allergies": "Allergies"}
_EXISTS_OPS = {"==", "in", "exists", "contains"}
_ABSENT_OPS = {"!=", "notIn", "notExists", "not_contains"}
_NUMERIC_OPS = {"==", "!=", ">", "<", ">=", "<="}


@dataclass
class Conversion:
    rule: Optional[Dict[str, Any]]
    issues: List[str] = field(default_factory=list)


def from_condition_tree(conditions: Any, card_config: Optional[Dict[str, Any]] = None) -> Conversion:
    """Convert `[{"type": "group", ...}]` (plus the card) to a rule document."""
    sets: Dict[str, Dict[str, Any]] = {}
    named: Dict[str, Dict[str, Any]] = {}
    issues: List[str] = []
    used: Dict[str, int] = {}

    def unique(base: str) -> str:
        base = short_label(base)
        n = used.get(base, 0) + 1
        used[base] = n
        return base if n == 1 else f"{base} {n}"

    def convert(node: Any) -> Optional[Dict[str, Any]]:
        if not isinstance(node, dict):
            issues.append(f"unexpected node {node!r}")
            return None
        if node.get("type") == "group":
            children = [c for c in (convert(ch) for ch in node.get("conditions") or []) if c is not None]
            if not children:
                return None
            op = (node.get("operator") or "AND").upper()
            if len(children) == 1 and op != "NOT":
                return children[0]
            key = {"AND": "all", "OR": "any", "NOT": "none"}.get(op)
            if key is None:
                issues.append(f"unknown group operator {op!r}")
                return None
            return {key: children}
        return convert_leaf(node)

    def coding_from(sel: Optional[Dict[str, Any]], default_system: str, raw_value: Any) -> Optional[Dict[str, Any]]:
        if sel and sel.get("code"):
            return {"system": sel.get("system") or default_system, "code": str(sel["code"]), "display": sel.get("display") or sel.get("name")}
        if raw_value not in (None, ""):
            return {"system": default_system, "code": str(raw_value), "display": None}
        return None

    def convert_leaf(leaf: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        src = leaf.get("dataSource")
        op = leaf.get("operator")
        value = leaf.get("value")
        sel = leaf.get("catalogSelection")

        if src == "patient.age":
            if op not in _NUMERIC_OPS:
                issues.append(f"patient.age: operator {op!r} is not a comparison")
                return None
            try:
                return {"age": {"op": op, "value": int(float(value))}}
            except (TypeError, ValueError):
                issues.append(f"patient.age: value {value!r} is not a number")
                return None

        if src == "patient.gender":
            node = {"gender": str(value).lower()}
            if op == "!=":
                return {"not": node}
            if op != "==":
                issues.append(f"patient.gender: operator {op!r} is not supported")
                return None
            return node

        if src in _SOURCE_KIND:
            kind, system, status = _SOURCE_KIND[src]
            coding = coding_from(sel, system, value) if op not in ("exists", "notExists") else None
            label = (coding or {}).get("display") or (coding or {}).get("code") or _PLAIN_SET_LABEL[src]
            name = unique(label)
            event: Dict[str, Any] = {"kind": kind, "status": status}
            if coding:
                event["codes"] = {"codes": [coding]}
            sets[name] = event
            if op in _EXISTS_OPS:
                return {"exists": name}
            if op in _ABSENT_OPS:
                return {"not": {"exists": name}}
            issues.append(f"{src}: operator {op!r} has no set equivalent (use equals / is one of / exists)")
            return None

        if src in ("lab.value", "vital.value"):
            coding = coding_from(sel, LOINC, None)
            if not coding:
                issues.append(f"{src}: needs a catalog selection with a code")
                return None
            if op not in _NUMERIC_OPS:
                issues.append(f"{src}: operator {op!r} is not a comparison")
                return None
            try:
                number = float(value)
            except (TypeError, ValueError):
                issues.append(f"{src}: value {value!r} is not a number")
                return None
            label = coding.get("display") or coding["code"]
            event = {"kind": "Observation", "status": ["final", "amended", "corrected"]}
            if coding["code"] in BP_COMPONENTS:
                event["codes"] = {"codes": [{"system": LOINC, "code": BP_PANEL, "display": "Blood pressure panel"}]}
                event["component"] = {"system": LOINC, "code": coding["code"], "display": BP_COMPONENTS[coding["code"]]}
            else:
                event["codes"] = {"codes": [coding]}
            set_name = unique(label)
            sets[set_name] = event
            sel_name = unique(f"Latest {label}")
            named[sel_name] = {"select": "latest", "of": set_name}
            return {"compare": {"left": sel_name, "op": op, "value": number}}

        if src == "encounter.lastDate":
            name = unique("Encounters")
            days = _days(value, issues, src)
            if days is None:
                return None
            sets[name] = {"kind": "Encounter", "window": {"last": days, "unit": "days"}}
            if op == "withinDays":
                return {"exists": name}
            if op == "olderThanDays":
                return {"not": {"exists": name}}
            issues.append(f"{src}: operator {op!r} is not a window test")
            return None

        if src == "screening.gap":
            coding = coding_from(sel, LOINC, None)
            if not coding:
                issues.append(f"{src}: needs a catalog selection with a code")
                return None
            days = _days(value, issues, src)
            if days is None:
                return None
            name = unique(coding.get("display") or coding["code"])
            sets[name] = {"kind": "Observation", "codes": {"codes": [coding]}, "window": {"last": days, "unit": "days"}}
            if op == "olderThanDays":
                return {"not": {"exists": name}}
            if op == "withinDays":
                return {"exists": name}
            issues.append(f"{src}: operator {op!r} is not a window test")
            return None

        issues.append(f"unknown data source {src!r}")
        return None

    when = convert(conditions if isinstance(conditions, dict) else {"type": "group", "operator": "AND", "conditions": conditions or []})
    if when is None:
        issues.append("no condition converted")
        return Conversion(None, issues)

    card = _card(card_config or {})
    return Conversion({"rule_version": RULE_VERSION, "sets": sets, "named": named, "when": when, "card": card}, issues)


_SEMANTIC_TAGS = {"disorder", "finding", "procedure", "situation", "event", "substance", "product"}


def short_label(display: str, limit: int = 40) -> str:
    """'Hemoglobin A1c/Hemoglobin.total in Blood' → 'Hemoglobin A1c'; 'X (disorder)' → 'X'."""
    text = (display or "").strip()
    # SNOMED semantic tags: "Essential hypertension (disorder)" → "Essential hypertension".
    # Plain string checks rather than a regex: the input is user-provided and
    # a `\s*(...)\s*$` pattern backtracks polynomially on runs of spaces.
    if text.endswith(")") and "(" in text:
        head, _, tag = text[:-1].rpartition("(")
        if tag.strip().lower() in _SEMANTIC_TAGS:
            text = head.strip()
    text = text.split("/", 1)[0] if "/" in text else text
    text = text.replace('"', "").replace("\\", "").strip()
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0].strip()
    return text or "Set"


def _days(value: Any, issues: List[str], src: str) -> Optional[int]:
    try:
        days = int(float(value))
    except (TypeError, ValueError):
        issues.append(f"{src}: value {value!r} is not a number of days")
        return None
    if days <= 0:
        issues.append(f"{src}: window must be positive, got {days}")
        return None
    return days


def _card(cfg: Dict[str, Any]) -> Dict[str, Any]:
    suggestions = []
    for s in cfg.get("suggestions") or []:
        if isinstance(s, dict) and s.get("label"):
            suggestions.append({"label": s["label"], "actions": s.get("actions") or []})
    links = [l for l in (cfg.get("links") or []) if isinstance(l, dict) and l.get("label") and l.get("url")]
    return {
        "summary": cfg.get("summary") or "Rule fired",
        "detail": cfg.get("detail") or "",
        "indicator": cfg.get("indicator") if cfg.get("indicator") in ("info", "warning", "critical") else "info",
        "source": cfg.get("source") or {"label": "CDS Studio"},
        "suggestions": suggestions,
        "links": [{"label": l["label"], "url": l["url"], "type": l.get("type") or "absolute"} for l in links],
    }
