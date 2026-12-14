"""Rule document (rule_version 2): what the Visual Builder edits.

A rule names **sets** of clinical events (a kind, a code filter, a status
filter, a time window), picks **named** selections out of them (latest,
earliest, max, min, count), and says **when** to fire as a tree of
predicates over those names. The **card** can quote named selections.

The document is data, not code: `rule_compiler.compile_rule` turns it into a
CQL Library that the existing bridge deploys and HAPI evaluates. Every block
here has one CQL target (docs/design/CDS_RULE_ENGINE.md §4), so the compiler
is a table and the semantics live in one engine.

Legacy condition trees (`[{"type": "group", ...}]`, the shape
`VisualServiceProvider` reads) convert through `rule_legacy.from_condition_tree`.
"""
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, model_validator

RULE_VERSION = 2

Kind = Literal[
    "Condition",
    "Observation",
    "MedicationRequest",
    "MedicationStatement",
    "Procedure",
    "Immunization",
    "Encounter",
    "AllergyIntolerance",
    "ServiceRequest",
    "Appointment",
    "DiagnosticReport",
]

WindowUnit = Literal["days", "weeks", "months", "years"]
Selector = Literal["latest", "earliest", "max", "min", "count"]
CompareOp = Literal["==", "!=", ">", "<", ">=", "<="]
Indicator = Literal["info", "warning", "critical"]


class Coding(BaseModel):
    system: str
    code: str
    display: Optional[str] = None


class CodeFilter(BaseModel):
    """Either a ValueSet canonical URL or an explicit list of codings."""

    valueset: Optional[str] = None
    codes: List[Coding] = Field(default_factory=list)

    @model_validator(mode="after")
    def _one_of(self) -> "CodeFilter":
        if bool(self.valueset) == bool(self.codes):
            raise ValueError("codes: give either `valueset` or a non-empty `codes` list")
        return self


class Window(BaseModel):
    """`last` N `unit` ending now. (Windows relative to another event: phase 2.)"""

    last: int = Field(gt=0)
    unit: WindowUnit = "days"


class EventSet(BaseModel):
    kind: Kind
    codes: Optional[CodeFilter] = None
    status: List[str] = Field(default_factory=list)
    window: Optional[Window] = None
    component: Optional[Coding] = None
    context: Optional[Literal["draft-orders"]] = None

    @model_validator(mode="after")
    def _shape(self) -> "EventSet":
        if self.component is not None and self.kind != "Observation":
            raise ValueError("component: only Observation sets have components")
        if self.context == "draft-orders":
            if self.kind not in ("ServiceRequest", "MedicationRequest"):
                raise ValueError("context draft-orders: kind must be ServiceRequest or MedicationRequest")
            if self.window is not None:
                raise ValueError("context draft-orders: a draft order has no window")
        return self


class Named(BaseModel):
    select: Selector
    of: str


class Age(BaseModel):
    op: CompareOp
    value: int = Field(ge=0)


class CountTest(BaseModel):
    of: str
    op: CompareOp
    value: int = Field(ge=0)


class Compare(BaseModel):
    """Compare a named selection's value: `left` is a `named` key."""

    left: str
    op: CompareOp
    value: float
    unit: Optional[str] = None


class Node(BaseModel):
    """Exactly one of the fields is set (the key names the block)."""

    all: Optional[List["Node"]] = None
    any: Optional[List["Node"]] = None
    none: Optional[List["Node"]] = None
    not_: Optional["Node"] = Field(default=None, alias="not")
    exists: Optional[str] = None
    count: Optional[CountTest] = None
    age: Optional[Age] = None
    gender: Optional[str] = None
    compare: Optional[Compare] = None

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _exactly_one(self) -> "Node":
        set_fields = [k for k in type(self).model_fields if getattr(self, k) is not None]
        if len(set_fields) != 1:
            raise ValueError(f"a node is exactly one block, got {set_fields or 'none'}")
        for k in ("all", "any", "none"):
            if getattr(self, k) is not None and not getattr(self, k):
                raise ValueError(f"{k}: needs at least one child")
        return self

    @property
    def block(self) -> str:
        return next(k for k in type(self).model_fields if getattr(self, k) is not None)


class Suggestion(BaseModel):
    label: str
    actions: List[Dict[str, Any]] = Field(default_factory=list)


class Link(BaseModel):
    label: str
    url: str
    type: str = "absolute"


class Card(BaseModel):
    summary: str
    detail: str = ""
    indicator: Indicator = "info"
    source: Dict[str, Any] = Field(default_factory=lambda: {"label": "CDS Studio"})
    suggestions: List[Suggestion] = Field(default_factory=list)
    links: List[Link] = Field(default_factory=list)


class RuleDocument(BaseModel):
    rule_version: Literal[2] = RULE_VERSION
    sets: Dict[str, EventSet] = Field(default_factory=dict)
    named: Dict[str, Named] = Field(default_factory=dict)
    when: Node
    card: Card

    @model_validator(mode="after")
    def _references(self) -> "RuleDocument":
        for name in list(self.sets) + list(self.named):
            if not name.strip() or '"' in name:
                raise ValueError(f"name {name!r}: must be non-empty and contain no double quote")
        clash = set(self.sets) & set(self.named)
        if clash:
            raise ValueError(f"names used for both a set and a named selection: {sorted(clash)}")
        for name, sel in self.named.items():
            if sel.of not in self.sets:
                raise ValueError(f"named {name!r}: `of` must be a set, got {sel.of!r}")
            if sel.select in ("max", "min") and self.sets[sel.of].kind != "Observation":
                raise ValueError(f"named {name!r}: max/min need an Observation set")
        self._check_node(self.when)
        return self

    def _check_node(self, node: Node) -> None:
        if node.exists is not None and node.exists not in self.sets:
            raise ValueError(f"exists: unknown set {node.exists!r}")
        if node.count is not None and node.count.of not in self.sets:
            raise ValueError(f"count: unknown set {node.count.of!r}")
        if node.compare is not None and node.compare.left not in self.named:
            raise ValueError(f"compare: `left` must be a named selection, got {node.compare.left!r}")
        for child in (node.all or []) + (node.any or []) + (node.none or []):
            self._check_node(child)
        if node.not_ is not None:
            self._check_node(node.not_)


def is_rule_document(value: Any) -> bool:
    """True when `value` is a v2 rule document rather than a legacy tree."""
    return isinstance(value, dict) and value.get("rule_version") == RULE_VERSION
