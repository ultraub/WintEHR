"""FHIR R4 resources -> OMOP CDM v5.4 rows. Pure functions, no I/O.

Each transform returns `Row`s. A row names its target table, the key that
identifies it across runs, and its column values. A value may be a `Ref`:
a pointer to the OMOP id of another FHIR resource, resolved by the loader,
so resources can arrive in any order.

Clinical events are routed by the DOMAIN of their standard concept, which is
the OMOP convention: a FHIR Condition whose code is an Observation-domain
concept lands in `observation`, not `condition_occurrence`. An unmapped code
(concept 0) goes to the table its FHIR resource type suggests.

Shows only what the data says: a missing value stays NULL; nothing is
filled with a plausible default except where the CDM requires a value, and
those cases are commented.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from .vocab import Concept

# Type concepts (vocabulary 'Type Concept'); worker.check_concepts verifies them.
TYPE_EHR = 32817
TYPE_EHR_PRESCRIPTION = 32838
TYPE_EHR_ADMINISTRATION = 32818

GENDER = {"male": 8507, "female": 8532}
# OMB race / ethnicity categories (urn:oid:2.16.840.1.113883.6.238) -> OMOP
RACE = {"2106-3": 8527, "2054-5": 8516, "2028-9": 8515, "1002-5": 8657, "2076-8": 8557}
ETHNICITY = {"2135-2": 38003563, "2186-5": 38003564}
# Encounter.class -> Visit concept. Same grouping OHDSI's ETL-Synthea uses.
VISIT_CLASS = {"IMP": 9201, "ACUTE": 9201, "NONAC": 9201, "EMER": 9203,
               "AMB": 9202, "VR": 9202, "HH": 9202, "SS": 9202, "OBSENC": 9202}
VISIT_TYPE_TEXT = {"inpatient": 9201, "emergency": 9203, "urgentcare": 9203,
                   "ambulatory": 9202, "wellness": 9202, "outpatient": 9202}

US_CORE = "http://hl7.org/fhir/us/core/StructureDefinition/"
NPI_SYSTEM = "http://hl7.org/fhir/sid/us-npi"
UCUM = "http://unitsofmeasure.org"

DOMAIN_TABLE = {"Condition": "condition_occurrence", "Procedure": "procedure_occurrence",
                "Measurement": "measurement", "Observation": "observation",
                "Drug": "drug_exposure", "Device": "device_exposure"}


@dataclass(frozen=True)
class Ref:
    """The OMOP id of (resource_type, fhir_id) in `table`, allocated on demand."""
    resource_type: str
    fhir_id: str
    table: str
    part: str = ""


@dataclass
class Row:
    table: str
    key: Ref                     # this row's own identity
    values: Dict[str, Any] = field(default_factory=dict)


class Context:
    """What a transform needs besides the resource: concepts and medications."""

    def __init__(self, lookup: Callable[[Optional[str], Optional[str], Optional[str]], Concept],
                 medications: Optional[Dict[str, Dict[str, Any]]] = None,
                 endpoints: Optional[Dict[str, Dict[str, Any]]] = None,
                 wado_base_url: Optional[str] = None):
        self.lookup = lookup
        self.medications = medications or {}
        self.endpoints = endpoints or {}
        self.wado_base_url = (wado_base_url or "").rstrip("/") or None
        self.unmapped: Dict[Tuple[str, str, str], List[Any]] = {}
        self.skipped: Dict[str, int] = {}

    def concept(self, codeable: Optional[Dict[str, Any]], resource_type: str) -> Concept:
        """Best concept for a CodeableConcept: the first coding with a standard
        mapping, else the first known source concept, else unmapped."""
        codings = (codeable or {}).get("coding") or []
        resolved = [self.lookup(c.get("system"), c.get("code"), c.get("display")) for c in codings if c.get("code")]
        for candidate in resolved:
            if candidate.concept_id:
                return candidate
        best = next((c for c in resolved if c.source_concept_id), resolved[0] if resolved else None)
        if best is None:
            text = (codeable or {}).get("text")
            return Concept(source_value=text)
        key = (best.system or "", best.source_value or "", resource_type)
        entry = self.unmapped.setdefault(key, [best.display, 0])
        entry[1] += 1
        return best

    def skip(self, resource_type: str, reason: str) -> List[Row]:
        key = f"{resource_type}: {reason}"
        self.skipped[key] = self.skipped.get(key, 0) + 1
        return []


# ---------------------------------------------------------------- helpers

def parse_dt(value: Optional[str]) -> Optional[datetime]:
    """FHIR date / dateTime / instant -> naive datetime in the time as written."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    try:
        if len(text) == 4:
            return datetime(int(text), 1, 1)
        if len(text) == 7:
            return datetime(int(text[:4]), int(text[5:7]), 1)
        return datetime.fromisoformat(text.replace("Z", "+00:00")).replace(tzinfo=None)
    except ValueError:
        return None


def _date(value: Optional[datetime]) -> Optional[date]:
    return value.date() if value else None


def _decimal(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None


def _clip(value: Any, length: int = 50) -> Optional[str]:
    if value is None:
        return None
    text = str(value)
    return text[:length] if text else None


def ref_of(reference: Optional[Dict[str, Any]], expected: str, table: str) -> Optional[Ref]:
    """`{reference: 'Patient/123'}` -> Ref, only for the expected resource type."""
    text = (reference or {}).get("reference") or ""
    if "/" not in text:
        return None
    rtype, _, rid = text.rpartition("/")
    rtype = rtype.rsplit("/", 1)[-1]
    return Ref(rtype, rid, table) if rtype == expected and rid else None


def _person(reference: Optional[Dict[str, Any]]) -> Optional[Ref]:
    return ref_of(reference, "Patient", "person")


def _visit(reference: Optional[Dict[str, Any]]) -> Optional[Ref]:
    return ref_of(reference, "Encounter", "visit_occurrence")


def _extension_code(resource: Dict[str, Any], url: str) -> Tuple[Optional[str], Optional[str]]:
    for ext in resource.get("extension") or []:
        if ext.get("url") != url:
            continue
        for inner in ext.get("extension") or []:
            coding = inner.get("valueCoding") or {}
            if inner.get("url") == "ombCategory" and coding.get("code"):
                return coding["code"], coding.get("display")
    return None, None


def _entered_in_error(resource: Dict[str, Any]) -> bool:
    if resource.get("status") == "entered-in-error":
        return True
    codes = [c.get("code") for c in ((resource.get("verificationStatus") or {}).get("coding") or [])]
    return "entered-in-error" in codes


# ---------------------------------------------------------------- people and places

def patient(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    born = parse_dt(resource.get("birthDate"))
    if born is None:
        return ctx.skip("Patient", "no birthDate (person.year_of_birth is required)")
    pid = resource["id"]
    race_code, race_text = _extension_code(resource, US_CORE + "us-core-race")
    eth_code, eth_text = _extension_code(resource, US_CORE + "us-core-ethnicity")
    gender = resource.get("gender")
    birth = resource.get("birthDate") or ""
    rows = [Row("person", Ref("Patient", pid, "person"), {
        "gender_concept_id": GENDER.get(gender, 0),
        "year_of_birth": born.year,
        "month_of_birth": born.month if len(birth) >= 7 else None,
        "day_of_birth": born.day if len(birth) >= 10 else None,
        "birth_datetime": born if len(birth) >= 10 else None,
        "race_concept_id": RACE.get(race_code, 0),
        "ethnicity_concept_id": ETHNICITY.get(eth_code, 0),
        "person_source_value": _clip(pid),
        "gender_source_value": _clip(gender),
        "gender_source_concept_id": 0,
        "race_source_value": _clip(race_text or race_code),
        "race_source_concept_id": 0,
        "ethnicity_source_value": _clip(eth_text or eth_code),
        "ethnicity_source_concept_id": 0,
    })]
    died = parse_dt(resource.get("deceasedDateTime"))
    if died:
        rows.append(Row("death", Ref("Patient", pid, "death"), {
            "person_id": Ref("Patient", pid, "person"),
            "death_date": died.date(), "death_datetime": died,
            "death_type_concept_id": TYPE_EHR,
        }))
    return rows


def practitioner(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    name = (resource.get("name") or [{}])[0]
    full = " ".join([*(name.get("given") or []), name.get("family") or ""]).strip() or name.get("text")
    npi = next((i.get("value") for i in resource.get("identifier") or [] if i.get("system") == NPI_SYSTEM), None)
    gender = resource.get("gender")
    return [Row("provider", Ref("Practitioner", resource["id"], "provider"), {
        "provider_name": _clip(full, 255), "npi": _clip(npi, 20),
        "gender_concept_id": GENDER.get(gender, 0),
        "provider_source_value": _clip(resource["id"]),
        "gender_source_value": _clip(gender),
    })]


def organization(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    return [Row("care_site", Ref("Organization", resource["id"], "care_site"), {
        "care_site_name": _clip(resource.get("name"), 255),
        "care_site_source_value": _clip(resource["id"]),
    })]


def encounter(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    person = _person(resource.get("subject"))
    period = resource.get("period") or {}
    start = parse_dt(period.get("start"))
    if person is None or start is None:
        return ctx.skip("Encounter", "no patient or no start")
    end = parse_dt(period.get("end")) or start  # visit_end_date is required
    class_code = (resource.get("class") or {}).get("code")
    type_cc = (resource.get("type") or [{}])[0]
    type_text = type_cc.get("text") or next((c.get("display") for c in type_cc.get("coding") or []), None)
    concept_id = VISIT_CLASS.get((class_code or "").upper()) or VISIT_TYPE_TEXT.get((class_code or "").lower(), 0)
    provider = next((ref_of(p.get("individual"), "Practitioner", "provider")
                     for p in resource.get("participant") or [] if p.get("individual")), None)
    return [Row("visit_occurrence", Ref("Encounter", resource["id"], "visit_occurrence"), {
        "person_id": person, "visit_concept_id": concept_id,
        "visit_start_date": start.date(), "visit_start_datetime": start,
        "visit_end_date": end.date(), "visit_end_datetime": end,
        "visit_type_concept_id": TYPE_EHR,
        "provider_id": provider,
        "care_site_id": ref_of(resource.get("serviceProvider"), "Organization", "care_site"),
        "visit_source_value": _clip(class_code or type_text),
        "visit_source_concept_id": 0,
    })]


# ---------------------------------------------------------------- clinical events

@dataclass
class Event:
    resource_type: str
    fhir_id: str
    concept: Concept
    default_domain: str
    person: Ref
    start: datetime
    part: str = ""
    end: Optional[datetime] = None
    visit: Optional[Ref] = None
    provider: Optional[Ref] = None
    type_concept_id: int = TYPE_EHR
    value_number: Optional[Decimal] = None
    value_concept: Optional[Concept] = None
    value_text: Optional[str] = None
    unit: Optional[Concept] = None
    range_low: Optional[Decimal] = None
    range_high: Optional[Decimal] = None
    quantity: Optional[Decimal] = None
    days_supply: Optional[int] = None
    refills: Optional[int] = None
    sig: Optional[str] = None


def route(event: Event) -> Row:
    """Build the row for the table the concept's domain selects."""
    c = event.concept
    table = DOMAIN_TABLE.get(c.domain_id if c.concept_id else event.default_domain) or \
        DOMAIN_TABLE.get(event.default_domain, "observation")
    key = Ref(event.resource_type, event.fhir_id, table, event.part)
    common = {"person_id": event.person, "visit_occurrence_id": event.visit, "provider_id": event.provider}
    start, end = event.start, event.end
    unit = event.unit
    value_concept_id = event.value_concept.concept_id if event.value_concept else None
    value_source = _clip(event.value_text if event.value_text is not None else
                         (event.value_concept.source_value if event.value_concept else None))
    source = {"source_value": _clip(c.source_value), "source_concept_id": c.source_concept_id}

    if table == "condition_occurrence":
        values = {"condition_concept_id": c.concept_id,
                  "condition_start_date": start.date(), "condition_start_datetime": start,
                  "condition_end_date": _date(end), "condition_end_datetime": end,
                  "condition_type_concept_id": event.type_concept_id,
                  "condition_source_value": source["source_value"],
                  "condition_source_concept_id": source["source_concept_id"]}
    elif table == "procedure_occurrence":
        values = {"procedure_concept_id": c.concept_id,
                  "procedure_date": start.date(), "procedure_datetime": start,
                  "procedure_end_date": _date(end), "procedure_end_datetime": end,
                  "procedure_type_concept_id": event.type_concept_id,
                  "procedure_source_value": source["source_value"],
                  "procedure_source_concept_id": source["source_concept_id"]}
    elif table == "measurement":
        values = {"measurement_concept_id": c.concept_id,
                  "measurement_date": start.date(), "measurement_datetime": start,
                  "measurement_type_concept_id": event.type_concept_id,
                  "value_as_number": event.value_number, "value_as_concept_id": value_concept_id,
                  "unit_concept_id": unit.concept_id if unit else None,
                  "range_low": event.range_low, "range_high": event.range_high,
                  "measurement_source_value": source["source_value"],
                  "measurement_source_concept_id": source["source_concept_id"],
                  "unit_source_value": _clip(unit.source_value) if unit else None,
                  "value_source_value": value_source}
    elif table == "drug_exposure":
        # drug_exposure_end_date is required. Without a stated end it is the
        # start plus the days of supply, or the start itself.
        stated_end = end
        if end is None:
            end = start + timedelta(days=event.days_supply) if event.days_supply else start
        values = {"drug_concept_id": c.concept_id,
                  "drug_exposure_start_date": start.date(), "drug_exposure_start_datetime": start,
                  "drug_exposure_end_date": end.date(), "drug_exposure_end_datetime": end,
                  "verbatim_end_date": _date(stated_end),
                  "drug_type_concept_id": event.type_concept_id,
                  "refills": event.refills, "quantity": event.quantity,
                  "days_supply": event.days_supply, "sig": event.sig,
                  "drug_source_value": source["source_value"],
                  "drug_source_concept_id": source["source_concept_id"]}
    elif table == "device_exposure":
        values = {"device_concept_id": c.concept_id,
                  "device_exposure_start_date": start.date(), "device_exposure_start_datetime": start,
                  "device_exposure_end_date": _date(end), "device_exposure_end_datetime": end,
                  "device_type_concept_id": event.type_concept_id,
                  "device_source_value": source["source_value"],
                  "device_source_concept_id": source["source_concept_id"]}
    else:
        values = {"observation_concept_id": c.concept_id,
                  "observation_date": start.date(), "observation_datetime": start,
                  "observation_type_concept_id": event.type_concept_id,
                  "value_as_number": event.value_number,
                  "value_as_string": _clip(event.value_text, 60),
                  "value_as_concept_id": value_concept_id,
                  "unit_concept_id": unit.concept_id if unit else None,
                  "observation_source_value": source["source_value"],
                  "observation_source_concept_id": source["source_concept_id"],
                  "unit_source_value": _clip(unit.source_value) if unit else None,
                  "value_source_value": value_source}
    return Row(table, key, {**common, **values})


def condition(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    start = parse_dt(resource.get("onsetDateTime")) or parse_dt((resource.get("onsetPeriod") or {}).get("start")) \
        or parse_dt(resource.get("recordedDate"))
    if person is None or start is None:
        return ctx.skip("Condition", "no patient or no onset/recorded date")
    return [route(Event("Condition", resource["id"], ctx.concept(resource.get("code"), "Condition"), "Condition",
                        person, start, end=parse_dt(resource.get("abatementDateTime")),
                        visit=_visit(resource.get("encounter"))))]


def procedure(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    period = resource.get("performedPeriod") or {}
    start = parse_dt(resource.get("performedDateTime")) or parse_dt(period.get("start"))
    if person is None or start is None:
        return ctx.skip("Procedure", "no patient or no performed date")
    return [route(Event("Procedure", resource["id"], ctx.concept(resource.get("code"), "Procedure"), "Procedure",
                        person, start, end=parse_dt(period.get("end")), visit=_visit(resource.get("encounter"))))]


def _apply_value(event: Event, holder: Dict[str, Any], ctx: Context) -> bool:
    """Copy a value[x] onto the event. Returns whether one was present."""
    quantity = holder.get("valueQuantity")
    if quantity:
        event.value_number = _decimal(quantity.get("value"))
        code = quantity.get("code") or quantity.get("unit")
        if code:
            event.unit = ctx.lookup(quantity.get("system") or UCUM, code, quantity.get("unit"))
        return True
    if holder.get("valueCodeableConcept"):
        event.value_concept = ctx.concept(holder["valueCodeableConcept"], "Observation.value")
        event.value_text = holder["valueCodeableConcept"].get("text") or event.value_concept.display
        return True
    for name in ("valueString", "valueBoolean", "valueInteger", "valueDateTime"):
        if name in holder:
            event.value_text = str(holder[name])
            if name == "valueInteger":
                event.value_number = _decimal(holder[name])
            return True
    return False


def observation(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    start = parse_dt(resource.get("effectiveDateTime")) or \
        parse_dt((resource.get("effectivePeriod") or {}).get("start")) or parse_dt(resource.get("issued"))
    if person is None or start is None:
        return ctx.skip("Observation", "no patient or no effective date")
    categories = {c.get("code") for cat in resource.get("category") or [] for c in cat.get("coding") or []}
    default = "Measurement" if categories & {"laboratory", "vital-signs"} else "Observation"
    visit = _visit(resource.get("encounter"))

    def build(holder: Dict[str, Any], part: str) -> Tuple[Event, bool]:
        event = Event("Observation", resource["id"], ctx.concept(holder.get("code"), "Observation"),
                      default, person, start, part=part, visit=visit)
        has_value = _apply_value(event, holder, ctx)
        reference = (holder.get("referenceRange") or [{}])[0]
        event.range_low = _decimal((reference.get("low") or {}).get("value"))
        event.range_high = _decimal((reference.get("high") or {}).get("value"))
        return event, has_value

    components = resource.get("component") or []
    parent, parent_has_value = build(resource, "")
    rows = [route(build(component, f"c{index}")[0]) for index, component in enumerate(components)]
    # A panel (blood pressure) carries its values in the components only.
    if parent_has_value or not components:
        rows.insert(0, route(parent))
    return rows


def _medication_concept(resource: Dict[str, Any], ctx: Context, resource_type: str) -> Concept:
    codeable = resource.get("medicationCodeableConcept")
    if codeable is None:
        reference = (resource.get("medicationReference") or {}).get("reference") or ""
        codeable = (ctx.medications.get(reference.rpartition("/")[2]) or {}).get("code")
    return ctx.concept(codeable, resource_type)


def medication_request(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    start = parse_dt(resource.get("authoredOn"))
    if person is None or start is None:
        return ctx.skip("MedicationRequest", "no patient or no authoredOn")
    dispense = resource.get("dispenseRequest") or {}
    supply = dispense.get("expectedSupplyDuration") or {}
    days = _decimal(supply.get("value")) if supply.get("code") in (None, "d") or supply.get("unit") in ("days", "day") else None
    event = Event("MedicationRequest", resource["id"], _medication_concept(resource, ctx, "MedicationRequest"),
                  "Drug", person, start, visit=_visit(resource.get("encounter")),
                  provider=ref_of(resource.get("requester"), "Practitioner", "provider"),
                  type_concept_id=TYPE_EHR_PRESCRIPTION,
                  end=parse_dt((dispense.get("validityPeriod") or {}).get("end")),
                  quantity=_decimal((dispense.get("quantity") or {}).get("value")),
                  days_supply=int(days) if days is not None else None,
                  refills=dispense.get("numberOfRepeatsAllowed") if isinstance(dispense.get("numberOfRepeatsAllowed"), int) else None,
                  sig=((resource.get("dosageInstruction") or [{}])[0]).get("text"))
    return [route(event)]


def medication_administration(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    period = resource.get("effectivePeriod") or {}
    start = parse_dt(resource.get("effectiveDateTime")) or parse_dt(period.get("start"))
    if person is None or start is None:
        return ctx.skip("MedicationAdministration", "no patient or no effective time")
    return [route(Event("MedicationAdministration", resource["id"],
                        _medication_concept(resource, ctx, "MedicationAdministration"), "Drug", person, start,
                        end=parse_dt(period.get("end")), visit=_visit(resource.get("context")),
                        type_concept_id=TYPE_EHR_ADMINISTRATION,
                        quantity=_decimal(((resource.get("dosage") or {}).get("dose") or {}).get("value"))))]


def immunization(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    if _entered_in_error(resource) or resource.get("status") == "not-done":
        return []
    person = _person(resource.get("patient"))
    start = parse_dt(resource.get("occurrenceDateTime"))
    if person is None or start is None:
        return ctx.skip("Immunization", "no patient or no occurrence date")
    return [route(Event("Immunization", resource["id"], ctx.concept(resource.get("vaccineCode"), "Immunization"),
                        "Drug", person, start, visit=_visit(resource.get("encounter")),
                        type_concept_id=TYPE_EHR_ADMINISTRATION))]


SNOMED = "http://snomed.info/sct"
# AllergyIntolerance.category -> the SNOMED concept the observation names;
# resolved through the vocabulary at run time (several are non-standard and
# map to a standard concept through 'Maps to').
ALLERGY_CATEGORY_CODE = {"medication": "416098002", "food": "414285001", "environment": "426232007"}
ALLERGY_ANY_CODE = "420134006"  # propensity to adverse reaction
# Codes the transforms look up that no resource carries; the worker warms the
# lookup with these before any transform runs.
PRESET_CODES = [(SNOMED, code) for code in (*ALLERGY_CATEGORY_CODE.values(), ALLERGY_ANY_CODE)]


def allergy(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    """AllergyIntolerance -> one `observation` row: the allergy kind as the
    concept and the allergen as the value (the OHDSI convention). A code that
    is itself a Condition-domain concept ("allergy to penicillin" as a
    disorder) goes to condition_occurrence as any condition would. Never
    domain-routed by the allergen: an RxNorm allergen is a Drug concept, and
    routing by it would record a drug exposure to the thing the patient
    reacts to.
    """
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("patient"))
    start = parse_dt(resource.get("onsetDateTime")) or parse_dt(resource.get("recordedDate"))
    if person is None or start is None:
        return ctx.skip("AllergyIntolerance", "no patient or no onset/recorded date")
    allergen = ctx.concept(resource.get("code"), "AllergyIntolerance")
    visit = _visit(resource.get("encounter"))
    if allergen.concept_id and allergen.domain_id == "Condition":
        return [route(Event("AllergyIntolerance", resource["id"], allergen, "Condition", person, start, visit=visit))]
    category = next((c for c in resource.get("category") or [] if c in ALLERGY_CATEGORY_CODE), None)
    kind = ctx.lookup(SNOMED, ALLERGY_CATEGORY_CODE.get(category, ALLERGY_ANY_CODE), category)
    kind = Concept(kind.concept_id, kind.source_concept_id, "Observation",
                   allergen.source_value, allergen.system, allergen.display)
    event = Event("AllergyIntolerance", resource["id"], kind, "Observation", person, start, visit=visit,
                  value_concept=allergen, value_text=(resource.get("code") or {}).get("text") or allergen.display)
    return [route(event)]


def _uid(value: Optional[str]) -> Optional[str]:
    return value[len("urn:oid:"):] if value and value.startswith("urn:oid:") else value or None


def imaging_study(resource: Dict[str, Any], ctx: Context) -> List[Row]:
    """ImagingStudy -> MI-CDM `image_occurrence`, one row per series.

    `image_occurrence.procedure_occurrence_id` is required, so the study also
    yields a procedure row of its own. After loading, the worker repoints the
    image rows at the procedure made from the matching FHIR Procedure when
    there is one, and drops this one (load.link_imaging_procedures).
    `image_feature` is not populated: WintEHR holds no image-derived findings.
    """
    if _entered_in_error(resource):
        return []
    person = _person(resource.get("subject"))
    started = parse_dt(resource.get("started"))
    study_uid = next((_uid(i.get("value")) for i in resource.get("identifier") or [] if i.get("value")), None)
    if person is None or started is None or not study_uid:
        return ctx.skip("ImagingStudy", "no patient, no start or no study UID")
    visit = _visit(resource.get("encounter"))
    fid = resource["id"]
    code = ctx.concept((resource.get("procedureCode") or [None])[0], "ImagingStudy")
    procedure_ref = Ref("ImagingStudy", fid, "procedure_occurrence")
    rows = [Row("procedure_occurrence", procedure_ref, {
        "person_id": person, "visit_occurrence_id": visit,
        # The code may belong to another domain; it is kept here regardless,
        # because the image rows need a procedure to hang from.
        "procedure_concept_id": code.concept_id if code.domain_id == "Procedure" else 0,
        "procedure_date": started.date(), "procedure_datetime": started,
        "procedure_type_concept_id": TYPE_EHR,
        "procedure_source_value": _clip(code.source_value),
        "procedure_source_concept_id": code.source_concept_id,
    })]
    endpoint = (ctx.endpoints.get(((resource.get("endpoint") or [{}])[0].get("reference") or "").rpartition("/")[2]) or {})
    for series in resource.get("series") or []:
        series_uid = _uid(series.get("uid"))
        if not series_uid:
            ctx.skip("ImagingStudy", "series without a UID")
            continue
        modality = series.get("modality") or {}
        # DICOM concepts are non-standard, so the id is the source concept's.
        modality_concept = ctx.lookup(modality.get("system"), modality.get("code"), modality.get("display"))
        if not (modality_concept.concept_id or modality_concept.source_concept_id) and modality.get("code"):
            entry = ctx.unmapped.setdefault((modality.get("system") or "", modality["code"], "ImagingStudy.modality"),
                                            [modality.get("display"), 0])
            entry[1] += 1
        site = series.get("bodySite") or {}
        site_concept = ctx.lookup(site.get("system"), site.get("code"), site.get("display")) if site.get("code") else None
        if ctx.wado_base_url:
            uri = f"{ctx.wado_base_url}/studies/{study_uid}/series/{series_uid}"
        else:
            uri = endpoint.get("address")  # as recorded on the study's Endpoint
        rows.append(Row("image_occurrence", Ref("ImagingStudy", fid, "image_occurrence", series_uid), {
            "person_id": person, "procedure_occurrence_id": procedure_ref, "visit_occurrence_id": visit,
            "anatomic_site_concept_id": (site_concept.concept_id or None) if site_concept else None,
            "wadors_uri": uri, "local_path": None,
            "image_occurrence_date": (parse_dt(series.get("started")) or started).date(),
            "image_study_uid": study_uid, "image_series_uid": series_uid,
            "modality_concept_id": modality_concept.concept_id or modality_concept.source_concept_id,
        }))
    return rows


# Order matters only for readability; references resolve in any order.
TRANSFORMS: Dict[str, Callable[[Dict[str, Any], Context], List[Row]]] = {
    "Practitioner": practitioner,
    "Organization": organization,
    "Patient": patient,
    "Encounter": encounter,
    "Condition": condition,
    "Procedure": procedure,
    "MedicationRequest": medication_request,
    "MedicationAdministration": medication_administration,
    "Immunization": immunization,
    "AllergyIntolerance": allergy,
    "Observation": observation,
    "ImagingStudy": imaging_study,  # after Procedure: its rows link to procedures
}


def codings_in(node: Any) -> Iterable[Tuple[str, str]]:
    """Every (system, code) pair anywhere in a resource, to pre-warm the lookup."""
    if isinstance(node, dict):
        system, code = node.get("system"), node.get("code")
        if isinstance(code, str) and code:
            yield (system if isinstance(system, str) else UCUM if "value" in node else "", code)
        for value in node.values():
            if isinstance(value, (dict, list)):
                yield from codings_in(value)
    elif isinstance(node, list):
        for item in node:
            yield from codings_in(item)
