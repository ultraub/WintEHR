"""
CDS Hooks Data Models
Implements CDS Hooks 2.0 specification data models
"""

from typing import List, Optional, Dict, Any, Union
from pydantic import BaseModel, Field, ValidationInfo, field_validator
from datetime import datetime
from enum import Enum


class HookType(str, Enum):
    """Standard CDS Hook types - CDS Hooks 2.0"""
    # Standard hooks in CDS Hooks 2.0
    PATIENT_VIEW = "patient-view"
    MEDICATION_PRESCRIBE = "medication-prescribe"
    ORDER_SIGN = "order-sign"
    ORDER_SELECT = "order-select"
    ENCOUNTER_START = "encounter-start"
    ENCOUNTER_DISCHARGE = "encounter-discharge"
    ALLERGYINTOLERANCE_CREATE = "allergyintolerance-create"
    APPOINTMENT_BOOK = "appointment-book"
    MEDICATION_REFILL = "medication-refill"
    ORDER_DISPATCH = "order-dispatch"
    PROBLEM_LIST_ITEM_CREATE = "problem-list-item-create"
    # Draft radiology reporting hooks (hookVersion 0.1.0, maturity 0 - Draft),
    # proposed in cds-hooks/docs PRs 669-673. Not in the published hook library.
    REPORT_CREATE = "report-create"
    REPORT_VIEW = "report-view"
    REPORT_ASSIST = "report-assist"
    REPORT_REVIEW = "report-review"
    REPORT_SIGN = "report-sign"


class IndicatorType(str, Enum):
    """Card indicator types"""
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class ActionType(str, Enum):
    """Action types for CDS cards"""
    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"


class SelectionBehavior(str, Enum):
    """Selection behavior for suggestions"""
    AT_MOST_ONE = "at-most-one"
    ANY = "any"


class PrefetchFailureMode(str, Enum):
    """Prefetch failure mode - CDS Hooks 2.0 (HAPI FHIR v8.2.0+)

    Determines behavior when prefetch query fails:
    - FAIL: Return error, service cannot execute
    - OMIT: Omit failed prefetch, continue with available data
    - OPERATION_OUTCOME: Include OperationOutcome resource for failed prefetch
    """
    FAIL = "fail"
    OMIT = "omit"
    OPERATION_OUTCOME = "operation-outcome"


class LinkType(str, Enum):
    """Link types"""
    ABSOLUTE = "absolute"
    SMART = "smart"


# Request Models
class PatientViewContext(BaseModel):
    """Context for patient-view hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")


class OrderSignContext(BaseModel):
    """Context for order-sign hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    draftOrders: List[Dict[str, Any]] = Field([], description="Draft order resources")


class OrderSelectContext(BaseModel):
    """Context for order-select hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    selections: List[str] = Field([], description="FHIR ids of the selected draftOrders entries, as <resourceType>/<id>")
    # A Bundle of the draft request resources, per the order-select hook
    # (the frontend sends buildDraftOrderBundle's output).
    draftOrders: Optional[Dict[str, Any]] = Field(None, description="Bundle of draft order resources")


class EncounterStartContext(BaseModel):
    """Context for encounter-start hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: str = Field(..., description="FHIR Encounter ID")


class EncounterDischargeContext(BaseModel):
    """Context for encounter-discharge hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: str = Field(..., description="FHIR Encounter ID")


class MedicationPrescribeContext(BaseModel):
    """Context for medication-prescribe hook"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    medications: List[Dict[str, Any]] = Field(..., description="Draft MedicationRequest resources")


class AllergyIntoleranceCreateContext(BaseModel):
    """Context for allergyintolerance-create hook (CDS Hooks 2.0)"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    allergyIntolerance: Dict[str, Any] = Field(..., description="Draft AllergyIntolerance resource")


class AppointmentBookContext(BaseModel):
    """Context for appointment-book hook (CDS Hooks 2.0)"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    appointments: List[Dict[str, Any]] = Field(..., description="Draft Appointment resources")


class MedicationRefillContext(BaseModel):
    """Context for medication-refill hook (CDS Hooks 2.0)"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    medications: List[Dict[str, Any]] = Field(..., description="Medication resources for refill")


class OrderDispatchContext(BaseModel):
    """Context for order-dispatch hook (CDS Hooks 2.0)"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    order: Dict[str, Any] = Field(..., description="Order being dispatched")


class ProblemListItemCreateContext(BaseModel):
    """Context for problem-list-item-create hook (CDS Hooks 2.0)"""
    patientId: str = Field(..., description="FHIR Patient ID")
    userId: str = Field(..., description="FHIR Practitioner ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    condition: Dict[str, Any] = Field(..., description="Draft Condition resource")


# Draft reporting hooks. The spec table types category and procedure as
# "string"/"array", but its JSON examples send FHIR CodeableConcept values
# (category as a list of CodeableConcept, procedure as one CodeableConcept).
# We follow the examples, so both fields are accepted as-is.
class ReportCreateContext(BaseModel):
    """Context for report-create hook (draft)"""
    userId: str = Field(..., description="Practitioner/<id> or PractitionerRole/<id>")
    patientId: str = Field(..., description="FHIR Patient ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    category: Any = Field(..., description="DiagnosticReport.category (e.g. v2-0074 RAD)")
    status: str = Field(..., description="DiagnosticReport.status (preliminary or partial preferred)")
    procedure: Optional[Any] = Field(None, description="DiagnosticReport.code (e.g. LOINC)")


class ReportViewContext(ReportCreateContext):
    """Context for report-view hook (draft): any report status"""
    reportId: str = Field(..., description="FHIR DiagnosticReport ID")
    status: str = Field(..., description="DiagnosticReport.status (partial, preliminary, final or amended)")


class ReportAssistContext(BaseModel):
    """Context for report-assist hook (draft): reportId and status optional"""
    userId: str = Field(..., description="Practitioner/<id> or PractitionerRole/<id>")
    patientId: str = Field(..., description="FHIR Patient ID")
    encounterId: Optional[str] = Field(None, description="FHIR Encounter ID")
    reportId: Optional[str] = Field(None, description="FHIR DiagnosticReport ID")
    category: Any = Field(..., description="DiagnosticReport.category")
    status: Optional[str] = Field(None, description="DiagnosticReport.status (preliminary or partial preferred)")
    procedure: Optional[Any] = Field(None, description="DiagnosticReport.code")


class ReportReviewContext(ReportViewContext):
    """Context for report-review hook (draft): fires before signing or amending.

    status is the report's status before the change (preliminary, final or amended).
    """
    status: str = Field(..., description="DiagnosticReport.status before the change (preliminary, final or amended)")


class ReportSignContext(ReportViewContext):
    """Context for report-sign hook (draft): fires after signing or amending.

    status is the new status (final or amended).
    """
    status: str = Field(..., description="DiagnosticReport.status after signing (final or amended)")


class FHIRAuthorization(BaseModel):
    """FHIR authorization information"""
    access_token: str = Field(..., description="OAuth2 access token")
    token_type: str = Field("Bearer", description="Token type")
    expires_in: Optional[int] = Field(None, description="Token expiration in seconds")
    scope: str = Field(..., description="OAuth2 scope")


class CDSHookRequest(BaseModel):
    """CDS Hook request format - CDS Hooks 2.0"""
    hook: HookType = Field(..., description="Hook type")
    hookInstance: str = Field(..., description="Unique hook instance ID (UUID)")
    context: Dict[str, Any] = Field(..., description="Hook context")
    fhirServer: Optional[str] = Field(None, description="FHIR server base URL (http or https)")
    fhirAuthorization: Optional[FHIRAuthorization] = Field(None, description="FHIR authorization")
    prefetch: Optional[Dict[str, Any]] = Field(None, description="Prefetched FHIR resources")

    @field_validator('fhirServer')
    @classmethod
    def validate_fhir_server_scheme(cls, v):
        """Require an http(s) URL — but do NOT require https.

        CDS Hooks 2.0 makes https conditional: the scheme "MUST be https when
        production data is exchanged". This platform never exchanges production
        data (synthetic Synthea only, by charter) and every real deployment of
        it — localhost dev, the wintehrdev demo box — serves plain http. An
        unconditional https check here 422'd every hook call in which the
        frontend included fhirServer (it sends window.location.origin), which
        silently disabled CDS on exactly the deployments this platform targets.
        """
        if v and not (v.startswith('https://') or v.startswith('http://')):
            raise ValueError('fhirServer must be an http(s) URL')
        return v

    @field_validator('hookInstance')
    @classmethod
    def validate_hook_instance(cls, v):
        """Validate hookInstance is a valid UUID format"""
        import uuid
        try:
            uuid.UUID(v)
        except ValueError:
            raise ValueError('hookInstance must be a valid UUID')
        return v


# Response Models
class Coding(BaseModel):
    """A FHIR Coding, as CDS Hooks uses it (Source.topic, override reasons)."""
    system: str = Field(..., description="Code system")
    code: str = Field(..., description="Code")
    display: Optional[str] = Field(None, description="Human-readable display")


class Source(BaseModel):
    """Source information for cards"""
    label: str = Field(..., description="Human-readable name")
    url: Optional[str] = Field(None, description="Source URL")
    icon: Optional[str] = Field(None, description="Icon URL")
    # The spec makes topic a Coding. A plain string is still accepted so
    # existing in-process services that set one keep validating.
    topic: Optional[Union[Coding, str]] = Field(None, description="Topic (a Coding per CDS Hooks 2.0)")


class Link(BaseModel):
    """Link in a card"""
    label: str = Field(..., description="Link text")
    url: str = Field(..., description="Link URL")
    type: LinkType = Field(LinkType.ABSOLUTE, description="Link type")
    appContext: Optional[str] = Field(None, description="Application context")


class Action(BaseModel):
    """Action within a suggestion"""
    type: ActionType = Field(..., description="Action type")
    description: Optional[str] = Field(None, description="Action description")
    resource: Optional[Dict[str, Any]] = Field(None, description="FHIR resource")
    resourceId: Optional[str] = Field(
        None,
        description="Relative reference (Type/id) to the resource a delete action removes (one string, per CDS Hooks 2.0)",
    )


def _split_resource_id_lists(v):
    """Older services send a list in Action.resourceId; the spec has one string.
    A delete with a list becomes one delete per reference. An empty list, or one
    with a blank entry, is refused (a delete with no target). Any other action
    type has no use for resourceId, so a list there is dropped and the action
    stays one."""
    if not isinstance(v, list):
        return v
    out = []
    for item in v:
        if isinstance(item, dict) and isinstance(item.get("resourceId"), list):
            refs = item["resourceId"]
            if item.get("type") in (ActionType.DELETE, ActionType.DELETE.value):
                if not refs or not all(isinstance(r, str) and r.strip() for r in refs):
                    raise ValueError("a delete action needs a resourceId (the list was empty or held a blank entry)")
                for ref in refs:
                    out.append({**item, "resourceId": ref})
            else:
                out.append({k: x for k, x in item.items() if k != "resourceId"})
        else:
            out.append(item)
    return out


class Suggestion(BaseModel):
    """Suggestion within a card"""
    label: str = Field(..., description="Suggestion label")
    uuid: Optional[str] = Field(None, description="Suggestion UUID")
    actions: Optional[List[Action]] = Field(None, description="Actions to perform")

    @field_validator('actions', mode='before')
    @classmethod
    def one_action_per_resource_id(cls, v):
        return _split_resource_id_lists(v)

    create: Optional[List[Dict[str, Any]]] = Field(None, description="Resources to create")
    update: Optional[List[Dict[str, Any]]] = Field(None, description="Resources to update")
    delete: Optional[List[Dict[str, Any]]] = Field(None, description="Resources to delete")


class OverrideReason(BaseModel):
    """Override reason for CDS Hooks 2.0"""
    code: str = Field(..., description="Code for override reason")
    system: Optional[str] = Field(None, description="Code system")
    display: Optional[str] = Field(None, description="Human-readable display")


class Card(BaseModel):
    """CDS Hook card - CDS Hooks 2.0"""
    uuid: Optional[str] = Field(None, description="Card UUID (optional per the CDS Hooks spec; auto-generated for external cards that omit it)")
    summary: str = Field(..., max_length=140, description="Brief summary")
    indicator: IndicatorType = Field(..., description="Urgency indicator")
    source: Source = Field(..., description="Source information")
    detail: Optional[str] = Field(None, description="Detailed information (markdown)")
    suggestions: Optional[List[Suggestion]] = Field(None, description="Suggested actions")
    links: Optional[List[Link]] = Field(None, description="External links")
    selectionBehavior: Optional[SelectionBehavior] = Field(None, description="Selection behavior")
    overrideReasons: Optional[List[OverrideReason]] = Field(None, description="Reasons for overriding (CDS Hooks 2.0)")
    
    @field_validator('uuid')
    @classmethod
    def validate_uuid(cls, v):
        """Validate UUID format when provided. uuid is optional per the spec."""
        if v is None:
            return v
        import uuid
        try:
            uuid.UUID(v)
        except ValueError:
            raise ValueError('Card uuid must be a valid UUID')
        return v


class SystemAction(BaseModel):
    """System action for auto-applying changes - CDS Hooks 2.0"""
    type: str = Field(..., description="Action type (create, update, delete)")
    resource: Dict[str, Any] = Field(..., description="FHIR resource to apply")


class CDSHookResponse(BaseModel):
    """CDS Hook response format - CDS Hooks 2.0"""
    cards: List[Card] = Field([], description="Decision support cards")
    systemActions: Optional[List[SystemAction]] = Field(None, description="System actions to auto-apply")


# Discovery Models
class PrefetchItem(BaseModel):
    """Prefetch item with optional failureMode - CDS Hooks 2.0"""
    query: str = Field(..., description="FHIR query template")
    failureMode: Optional[PrefetchFailureMode] = Field(
        PrefetchFailureMode.OMIT,
        description="Behavior when prefetch fails (CDS Hooks 2.0, HAPI FHIR v8.2.0+)"
    )


class Prefetch(BaseModel):
    """Prefetch configuration - supports both simple templates and CDS Hooks 2.0 format"""
    pass  # This is a flexible object - can contain any FHIR queries


class CDSService(BaseModel):
    """CDS Service definition - CDS Hooks 2.0 compliant"""
    hook: HookType = Field(..., description="Hook type")
    title: Optional[str] = Field(None, description="Human-readable title")
    description: str = Field(..., description="Service description")
    id: str = Field(..., description="Service identifier")
    prefetch: Optional[Dict[str, Union[str, PrefetchItem]]] = Field(
        None,
        description="Prefetch templates (string or PrefetchItem with failureMode)"
    )
    usageRequirements: Optional[str] = Field(None, description="Usage requirements")


class CDSServicesResponse(BaseModel):
    """CDS Services discovery response"""
    services: List[CDSService] = Field(..., description="Available services")


# Feedback Models - CDS Hooks 2.0
class FeedbackOutcome(str, Enum):
    """Feedback outcome types"""
    ACCEPTED = "accepted"
    OVERRIDDEN = "overridden"


class FeedbackOverrideReason(BaseModel):
    """Override reason in feedback - CDS Hooks 2.0"""
    key: str = Field(..., description="Reason identifier provided by service")
    userComment: Optional[str] = Field(None, description="Optional free text field")


class AcceptedSuggestion(BaseModel):
    """Accepted suggestion in feedback.

    Per CDS Hooks 2.0 the spec only requires `id`. We extend the shape with
    `actions` so the client can hand the backend the full action list it
    just asked the user to confirm — the feedback handler executes those
    actions (create/update/delete FHIR resources) keyed for idempotency by
    `(hookInstance, id)`. Without this extension, an Accept click only
    records analytics; the proposed resource never lands.
    """
    id: str = Field(..., description="Suggestion UUID")
    actions: Optional[List[Action]] = Field(
        None,
        description=(
            "WintEHR extension: the suggestion's action list, sent so the "
            "backend can execute the proposed FHIR mutations. Optional — "
            "if absent, only the feedback analytics row is recorded."
        ),
    )

    @field_validator('actions', mode='before')
    @classmethod
    def one_action_per_resource_id(cls, v):
        return _split_resource_id_lists(v)


class FeedbackItem(BaseModel):
    """Individual feedback item - CDS Hooks 2.0"""
    card: str = Field(..., description="Card UUID")
    # The spec hangs hookInstance off the original hook *request*, but for
    # feedback we need to know which invocation this item refers to so we
    # can dedup action execution by (hookInstance, suggestion.id). Allow
    # the client to echo it back here.
    hookInstance: Optional[str] = Field(
        None,
        description="Hook invocation ID; used for idempotency on accepted-action execution",
    )
    outcome: FeedbackOutcome = Field(..., description="Outcome (accepted or overridden)")
    outcomeTimestamp: datetime = Field(..., description="ISO timestamp in UTC")
    acceptedSuggestions: Optional[List[AcceptedSuggestion]] = Field(None, description="Accepted suggestions (when outcome is accepted)")
    overrideReason: Optional[FeedbackOverrideReason] = Field(None, description="Override reason (when outcome is overridden)")
    
    @field_validator('acceptedSuggestions')
    @classmethod
    def validate_accepted_suggestions(cls, v, info: ValidationInfo):
        """Accepted suggestions only valid when outcome is accepted"""
        if v and info.data.get('outcome') != FeedbackOutcome.ACCEPTED:
            raise ValueError('acceptedSuggestions can only be provided when outcome is accepted')
        return v

    @field_validator('overrideReason')
    @classmethod
    def validate_override_reason(cls, v, info: ValidationInfo):
        """Override reason only valid when outcome is overridden"""
        if v and info.data.get('outcome') != FeedbackOutcome.OVERRIDDEN:
            raise ValueError('overrideReason can only be provided when outcome is overridden')
        return v


class FeedbackRequest(BaseModel):
    """Feedback request - CDS Hooks 2.0.

    The CDS Hooks 2.0 spec defines only ``feedback: FeedbackItem[]``. We
    extend the request with optional ``patientId`` / ``userId`` /
    ``encounterId`` fields because the WintEHR-extension feedback path
    can execute the suggestion's ``actions[].resource`` server-side
    (creating MedicationRequest/ServiceRequest/Condition on the patient).
    Without these fields the executor has no patient context, the auto-
    injected ``subject`` reference becomes ``Patient/`` (empty), and HAPI
    rejects the create with HAPI-0508.

    The router already reads these via ``getattr(feedback, ..., None)``;
    declaring them here just stops Pydantic from stripping them.
    """
    feedback: List[FeedbackItem] = Field(..., description="Feedback items")
    patientId: Optional[str] = Field(
        None,
        description="FHIR Patient ID for action execution (WintEHR extension).",
    )
    userId: Optional[str] = Field(
        None,
        description="FHIR Practitioner ID for action requester (WintEHR extension).",
    )
    encounterId: Optional[str] = Field(
        None,
        description="FHIR Encounter ID for action context (WintEHR extension).",
    )


# Hook Configuration Models (for internal use)
class HookCondition(BaseModel):
    """Hook condition"""
    type: str = Field(..., description="Condition type")
    parameters: Dict[str, Any] = Field(default_factory=dict, description="Condition parameters")


class HookAction(BaseModel):
    """Hook action"""
    type: str = Field(..., description="Action type")
    parameters: Dict[str, Any] = Field(default_factory=dict, description="Action parameters")


class HookConfiguration(BaseModel):
    """Hook configuration (internal)"""
    id: str = Field(..., description="Hook ID")
    hook: HookType = Field(..., description="Hook type")
    title: Optional[str] = Field(None, description="Hook title")
    description: str = Field(..., description="Hook description")
    enabled: bool = Field(True, description="Hook enabled")
    conditions: List[HookCondition] = Field(default_factory=list, description="Hook conditions")
    actions: List[HookAction] = Field(default_factory=list, description="Hook actions")
    prefetch: Optional[Dict[str, str]] = Field(None, description="Prefetch templates")
    usageRequirements: Optional[str] = Field(None, description="Usage requirements")
    displayBehavior: Optional[Dict[str, Any]] = Field(None, description="Display behavior configuration")
    created_at: Optional[datetime] = Field(None, description="Creation timestamp")
    updated_at: Optional[datetime] = Field(None, description="Update timestamp")