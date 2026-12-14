library CkdNephrologyReferral version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "SNOMED": 'http://snomed.info/sct'
code "Chronic kidney disease stage 3 code": '433144002' from "SNOMED" display 'Chronic kidney disease stage 3 (disorder)'
context Patient
define "Chronic kidney disease stage 3": [Condition: "Chronic kidney disease stage 3 code"] X where exists (X.clinicalStatus.coding SC where SC.code in { 'active' })
define "Check 1": exists "Chronic kidney disease stage 3"
define Applicability: "Check 1"
define CardSummary: 'Consider nephrology referral'
define CardDetail: 'Chronic kidney disease stage 3 is on the problem list. KDIGO suggests nephrology involvement when eGFR is below 30 or declining rapidly; review trajectory and albuminuria.'
