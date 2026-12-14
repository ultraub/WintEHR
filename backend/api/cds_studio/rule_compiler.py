"""Rule document → CQL Library.

One CQL target per block (docs/design/CDS_RULE_ENGINE.md §4). Two rules
learned on wintehrdev shape every emitted window (§8):

* A window must be written as `<date> same or after start of W and
  <date> same or before end of W`, never `during W` / `in W`. The
  cql-to-elm date-range optimisation folds `during` into a HAPI search,
  and on hapi:v8.8.0-1 that search throws ClassCastException which
  `$apply` swallows into "no cards". The bounded form costs the same as
  the Python evaluator's own query.
* `$apply` hides evaluation errors, so the deploy step must run
  `Library/$evaluate` once (also warms the compiled Library).

The emitted library follows the bridge's conventions
(`cql_artifact_builder`): `define Applicability` gates the card,
`CardSummary` / `CardDetail` are bound as dynamicValues.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from .rule_model import Card, Compare, EventSet, Node, RuleDocument

KNOWN_SYSTEMS = {
    "http://snomed.info/sct": "SNOMED",
    "http://loinc.org": "LOINC",
    "http://www.nlm.nih.gov/research/umls/rxnorm": "RxNorm",
    "http://hl7.org/fhir/sid/cvx": "CVX",
    "http://hl7.org/fhir/sid/icd-10-cm": "ICD10CM",
    "http://www.whocc.no/atc": "ATC",
    "http://unitsofmeasure.org": "UCUM",
}

# Per kind: the retrieve's code path is implicit; here is the date expression
# (with `{a}` = alias prefix, e.g. "X.") and how the status filter is written.
_DATE: Dict[str, str] = {
    "Observation": "({a}effective as FHIR.dateTime)",
    "Condition": "({a}onset as FHIR.dateTime)",
    "MedicationRequest": "{a}authoredOn",
    "MedicationStatement": "({a}effective as FHIR.dateTime)",
    "Procedure": "({a}performed as FHIR.dateTime)",
    "Immunization": "({a}occurrence as FHIR.dateTime)",
    "Encounter": "{a}period.start",
    "AllergyIntolerance": "{a}recordedDate",
    "ServiceRequest": "{a}authoredOn",
    "Appointment": "{a}start",
    "DiagnosticReport": "({a}effective as FHIR.dateTime)",
}
_CLINICAL_STATUS = {"Condition", "AllergyIntolerance"}

# Kinds whose code filter goes into the where clause instead of the retrieve.
# HAPI 8.8.0-1's CQL engine turns `[MedicationRequest: "code"]` into a fetch
# of every MedicationRequest on the server and filters in memory: 7 s on
# wintehrdev against 55 ms for the bare retrieve, while the coded retrieve is
# the fast form for every other kind (docs/design/CDS_RULE_ENGINE.md §8).
_CODE_IN_WHERE = {"MedicationRequest": "medication", "MedicationStatement": "medication"}

_PLACEHOLDER = re.compile(r"\{([^{}]+)\}")


@dataclass
class CompiledRule:
    cql: str
    library_name: str
    data_requirements: List[Dict[str, Any]] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)


def library_name_for(service_id: str) -> str:
    parts = re.split(r"[^A-Za-z0-9]+", service_id or "")
    name = "".join(p[:1].upper() + p[1:] for p in parts if p)
    if not name or not name[0].isalpha():
        name = "Rule" + name
    return name


def compile_rule(
    rule: RuleDocument,
    *,
    service_id: str,
    hook_type: str = "patient-view",
    valueset_codes: Optional[Dict[str, List[Dict[str, Any]]]] = None,
) -> CompiledRule:
    """`valueset_codes` maps a ValueSet canonical URL to its member codes
    (the Studio's composed ValueSets). Only kinds in `_CODE_IN_WHERE` use it:
    their ValueSet is inlined as a concept so the filter can stay in the where
    clause (the engine's in-memory `in "VS"` test fails on HAPI 8.8.0-1 with
    an empty-body $expand). Other kinds keep the ValueSet retrieve."""
    c = _Compiler(rule, service_id, hook_type, valueset_codes or {})
    return c.run()


def q(name: str) -> str:
    """Quote a CQL identifier."""
    return '"' + name.replace('"', "") + '"'


def s(text: str) -> str:
    """Quote a CQL string literal."""
    return "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"


class _Compiler:
    def __init__(self, rule: RuleDocument, service_id: str, hook_type: str, valueset_codes: Optional[Dict[str, List[Dict[str, Any]]]] = None):
        self.rule = rule
        self.valueset_codes = valueset_codes or {}
        self._valueset_retrieve: set = set()  # where-clause kinds whose ValueSet has no known expansion
        self.service_id = service_id
        self.hook_type = hook_type
        self.library_name = library_name_for(service_id)
        self.systems: Dict[str, str] = {}  # url -> codesystem name
        self.header: List[str] = []
        self.body: List[str] = []
        self.warnings: List[str] = []
        self.data_requirements: List[Dict[str, Any]] = []
        self._terminology: Dict[str, str] = {}  # set name -> identifier used in the retrieve
        self._derived: set = set()  # which "<named> Value"/"<named> Date" defines exist

    # ---- entry -------------------------------------------------------------

    def run(self) -> CompiledRule:
        for name, ev in self.rule.sets.items():
            self._terminology[name] = self._declare_terminology(name, ev)
        for name, ev in self.rule.sets.items():
            self._emit_set(name, ev)
        for name, sel in self.rule.named.items():
            self._emit_named(name, sel.select, sel.of)
        self._emit_applicability()
        self._emit_card(self.rule.card)

        lines = [
            f"library {self.library_name} version '0.0.1'",
            "using FHIR version '4.0.1'",
            "include FHIRHelpers version '4.0.1' called FHIRHelpers",
        ]
        for url, name in self.systems.items():
            lines.append(f"codesystem {q(name)}: {s(url)}")
        lines += self.header
        lines.append("context Patient")
        lines += self.body
        return CompiledRule("\n".join(lines) + "\n", self.library_name, self.data_requirements, self.warnings)

    # ---- terminology -------------------------------------------------------

    def _system_name(self, url: str) -> str:
        if url not in self.systems:
            base = KNOWN_SYSTEMS.get(url) or f"CodeSystem{len(self.systems) + 1}"
            self.systems[url] = base
        return self.systems[url]

    def _declare_terminology(self, name: str, ev: EventSet) -> str:
        """Emit valueset / code / concept declarations; return the retrieve's terminology identifier ('' if none)."""
        req: Dict[str, Any] = {"type": ev.kind}
        if ev.component is not None:
            comp_name = f"{name} component"
            self.header.append(
                f"code {q(comp_name)}: {s(ev.component.code)} from {q(self._system_name(ev.component.system))}"
                + (f" display {s(ev.component.display)}" if ev.component.display else "")
            )
        if ev.codes is None:
            if ev.context != "draft-orders":
                self.warnings.append(f"set {name!r}: no code filter, the retrieve reads every {ev.kind} of the patient")
            self.data_requirements.append(req)
            return ""
        codings: List[Dict[str, Any]]
        if ev.codes.valueset:
            req["codeFilter"] = [{"path": "code", "valueSet": ev.codes.valueset}]
            self.data_requirements.append(req)
            expansion = self.valueset_codes.get(ev.codes.valueset) if ev.kind in _CODE_IN_WHERE else None
            if not expansion:
                if ev.kind in _CODE_IN_WHERE:
                    self._valueset_retrieve.add(name)
                    self.warnings.append(
                        f"set {name!r}: ValueSet {ev.codes.valueset} is not a Studio ValueSet, so the retrieve carries it; "
                        f"HAPI 8.8 reads every {ev.kind} on the server for that form (seconds per patient). Prefer codes or a composed ValueSet."
                    )
                vs_name = f"{name} ValueSet"
                self.header.append(f"valueset {q(vs_name)}: {s(ev.codes.valueset)}")
                return q(vs_name)
            codings = [dict(c) for c in expansion]
        else:
            codings = [c.model_dump(exclude_none=True) for c in ev.codes.codes]
            req["codeFilter"] = [{"path": "code", "code": codings}]
            self.data_requirements.append(req)
        code_names = []
        for i, coding in enumerate(codings, 1):
            code_name = f"{name} code" if len(codings) == 1 else f"{name} code {i}"
            self.header.append(
                f"code {q(code_name)}: {s(str(coding['code']))} from {q(self._system_name(coding['system']))}"
                + (f" display {s(coding['display'])}" if coding.get('display') else "")
            )
            code_names.append(code_name)
        if len(code_names) == 1:
            return q(code_names[0])
        concept_name = f"{name} codes"
        self.header.append(f"concept {q(concept_name)}: {{ {', '.join(q(c) for c in code_names)} }}")
        return q(concept_name)

    # ---- sets --------------------------------------------------------------

    def _emit_set(self, name: str, ev: EventSet) -> None:
        term = self._terminology[name]
        clauses: List[str] = []
        if term and ev.kind in _CODE_IN_WHERE and name not in self._valueset_retrieve:
            retrieve = f"[{ev.kind}]"
            clauses.append(f"FHIRHelpers.ToConcept(X.{_CODE_IN_WHERE[ev.kind]} as FHIR.CodeableConcept) ~ {term}")
        else:
            retrieve = f"[{ev.kind}: {term}]" if term else f"[{ev.kind}]"
        statuses = list(ev.status)
        if ev.context == "draft-orders":
            statuses = ["draft"]
        if statuses:
            values = "{ " + ", ".join(s(v) for v in statuses) + " }"
            if ev.kind in _CLINICAL_STATUS:
                clauses.append(f"exists (X.clinicalStatus.coding SC where SC.code in {values})")
            else:
                clauses.append(f"X.status in {values}")
        if ev.window is not None:
            win = f"{name} Window"
            self.body.append(f"define {q(win)}: Interval[Now() - {ev.window.last} {ev.window.unit}, Now()]")
            date = _DATE[ev.kind].format(a="X.")
            clauses.append(f"{date} same or after start of {q(win)}")
            clauses.append(f"{date} same or before end of {q(win)}")
        where = (" where " + " and ".join(clauses)) if clauses else ""
        self.body.append(f"define {q(name)}: {retrieve} X{where}")

    # ---- named selections --------------------------------------------------

    def _emit_named(self, name: str, select: str, of: str) -> None:
        ev = self.rule.sets[of]
        sort_key = _unwrap(_DATE[ev.kind].format(a=""))
        if select == "count":
            self.body.append(f"define {q(name)}: Count({q(of)})")
            return
        if select in ("latest", "earliest"):
            fn = "Last" if select == "latest" else "First"
            self.body.append(f"define {q(name)}: {fn}({q(of)} X sort by FHIRHelpers.ToDateTime({sort_key}))")
            if ev.kind == "Observation":
                value_expr = self._observation_value(q(name), of)
                self.body.append(f"define {q(name + ' Value')}: {value_expr}")
                self._derived.add(name + " Value")
            self.body.append(f"define {q(name + ' Date')}: FHIRHelpers.ToDateTime({_DATE[ev.kind].format(a=q(name) + '.')})")
            self._derived.add(name + " Date")
            return
        # max / min over Observation values (validated by the model)
        fn = "Max" if select == "max" else "Min"
        value_expr = self._observation_value("X", of)
        self.body.append(f"define {q(name)}: {fn}({q(of)} X return {value_expr})")

    def _observation_value(self, alias: str, set_name: str) -> str:
        ev = self.rule.sets[set_name]
        if ev.component is not None:
            comp = q(f"{set_name} component")
            return (
                f"FHIRHelpers.ToQuantity((singleton from ({alias}.component C where C.code ~ {comp})).value as FHIR.Quantity)"
            )
        return f"FHIRHelpers.ToQuantity({alias}.value as FHIR.Quantity)"

    # ---- predicates --------------------------------------------------------

    def _emit_applicability(self) -> None:
        """The root group's children become `Check 1..n` defines and
        Applicability combines them, so `Library/$evaluate` can say which
        check held for a patient (the Test step's explanation). A single
        block is `Check 1` alone."""
        root = self.rule.when
        while root.block in ("all", "any") and len(root.all or root.any or []) == 1:
            root = (root.all or root.any)[0]
        if root.block in ("all", "any", "none"):
            children = root.all or root.any or root.none
            joiner = " or " if root.block in ("any", "none") else " and "
        else:
            children, joiner = [root], " and "
        names = []
        for i, child in enumerate(children, 1):
            name = f"Check {i}"
            self.body.append(f"define {q(name)}: {_unwrap(self._node(child))}")
            names.append(q(name))
        combined = joiner.join(names)
        if root.block == "none":
            combined = f"not ({combined})" if len(names) > 1 else f"not {combined}"
        self.body.append(f"define Applicability: {combined}")

    def _node(self, node: Node) -> str:
        b = node.block
        if b in ("all", "any"):
            children = node.all if b == "all" else node.any
            if len(children) == 1:
                return self._node(children[0])
            return "(" + f" {'and' if b == 'all' else 'or'} ".join(self._node(n) for n in children) + ")"
        if b == "none":
            return "not " + (self._node(node.none[0]) if len(node.none) == 1 else "(" + " or ".join(self._node(n) for n in node.none) + ")")
        if b == "not_":
            return f"not {self._node(node.not_)}"
        if b == "exists":
            return f"exists {q(node.exists)}"
        if b == "count":
            return f"Count({q(node.count.of)}) {_op(node.count.op)} {node.count.value}"
        if b == "age":
            return f"AgeInYears() {_op(node.age.op)} {node.age.value}"
        if b == "gender":
            return f"Patient.gender = {s(node.gender)}"
        if b == "compare":
            return self._compare(node.compare)
        raise ValueError(f"unknown block {b}")  # pragma: no cover - model forbids

    def _compare(self, cmp: Compare) -> str:
        sel = self.rule.named[cmp.left]
        op = _op(cmp.op)
        number = _num(cmp.value)
        if sel.select == "count":
            return f"{q(cmp.left)} {op} {int(cmp.value)}"
        if sel.select in ("max", "min"):
            left = q(cmp.left)
        else:
            if cmp.left + " Value" not in self._derived:
                raise ValueError(f"compare: {cmp.left!r} selects from a {self.rule.sets[sel.of].kind} set, which has no value")
            left = q(cmp.left + " Value")
        if cmp.unit:
            return f"({left} is not null and {left} {op} {number} {s(cmp.unit)})"
        return f"({left} is not null and {left}.value {op} {number})"

    # ---- card --------------------------------------------------------------

    def _emit_card(self, card: Card) -> None:
        self.body.append(f"define CardSummary: {self._template(card.summary)}")
        if card.detail:
            self.body.append(f"define CardDetail: {self._template(card.detail)}")

    def _template(self, text: str) -> str:
        """'Last HbA1c {LatestA1c.value} on {LatestA1c.date}' → CQL string concatenation."""
        parts: List[str] = []
        pos = 0
        for m in _PLACEHOLDER.finditer(text):
            if m.start() > pos:
                parts.append(s(text[pos:m.start()]))
            parts.append(self._placeholder(m.group(1).strip()))
            pos = m.end()
        if pos < len(text):
            parts.append(s(text[pos:]))
        return " + ".join(parts) if parts else "''"

    def _placeholder(self, ref: str) -> str:
        name, _, attr = ref.partition(".")
        attr = attr or "value"
        if name not in self.rule.named:
            self.warnings.append(f"card: {{{ref}}} is not a named selection; left as text")
            return s("{" + ref + "}")
        sel = self.rule.named[name]
        if sel.select == "count" or attr == "count":
            return f"ToString({q(name)})"
        if attr == "date" and name + " Date" in self._derived:
            return f"Coalesce(ToString({q(name + ' Date')}), '?')"
        if attr == "unit":
            target = q(name) if sel.select in ("max", "min") else q(name + " Value")
            return f"Coalesce({target}.unit, '')"
        target = q(name) if sel.select in ("max", "min") else q(name + " Value")
        if sel.select in ("latest", "earliest") and name + " Value" not in self._derived:
            self.warnings.append(f"card: {{{ref}}} selects from a set with no value; left as text")
            return s("{" + ref + "}")
        return f"Coalesce(ToString({target}.value), '?')"


def _unwrap(expr: str) -> str:
    """Drop one pair of outer parentheses when they enclose the whole expression."""
    if not (expr.startswith("(") and expr.endswith(")")):
        return expr
    depth = 0
    for i, ch in enumerate(expr):
        depth += (ch == "(") - (ch == ")")
        if depth == 0 and i < len(expr) - 1:
            return expr
    return expr[1:-1]


def _op(op: str) -> str:
    return {"==": "=", "!=": "!="}.get(op, op)


def _num(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else repr(float(value))
