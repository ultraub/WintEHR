library HypertensionFollowup version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "SNOMED": 'http://snomed.info/sct'
code "Essential hypertension code": '59621000' from "SNOMED" display 'Essential hypertension (disorder)'
context Patient
define "Essential hypertension": [Condition: "Essential hypertension code"] X where exists (X.clinicalStatus.coding SC where SC.code in { 'active' })
define "Encounters Window": Interval[Now() - 180 days, Now()]
define "Encounters": [Encounter] X where X.period.start same or after start of "Encounters Window" and X.period.start same or before end of "Encounters Window"
define Applicability: exists "Essential hypertension" and not exists "Encounters"
define CardSummary: 'Hypertension follow-up is overdue'
define CardDetail: 'This patient has essential hypertension on the problem list and no encounter in the last six months.'
