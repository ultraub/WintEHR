library ZzSpikeHypertensionFollowup version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "SNOMED": 'http://snomed.info/sct'
code "Hypertension": '59621000' from "SNOMED"
context Patient
define "ActiveHypertension": [Condition: "Hypertension"] C where C.clinicalStatus ~ Code { code: 'active', system: 'http://terminology.hl7.org/CodeSystem/condition-clinical' }
define "Lookback": Interval[Now() - 180 days, Now()]
define "RecentEncounters": [Encounter] E where E.period during "Lookback"
define Applicability: exists "ActiveHypertension" and not exists "RecentEncounters"
define CardSummary: 'Hypertension follow-up is overdue'
