library ZzSpikeCkdReferral version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "SNOMED": 'http://snomed.info/sct'
code "CKD3": '433144002' from "SNOMED"
context Patient
define "ActiveCKD3": [Condition: "CKD3"] C where C.clinicalStatus ~ Code { code: 'active', system: 'http://terminology.hl7.org/CodeSystem/condition-clinical' }
define Applicability: exists "ActiveCKD3"
define CardSummary: 'Consider nephrology referral'
