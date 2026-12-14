library AceInhibitorPotassiumCheck version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "RxNorm": 'http://www.nlm.nih.gov/research/umls/rxnorm'
codesystem "LOINC": 'http://loinc.org'
code "ACE inhibitor orders code 1": '314076' from "RxNorm" display 'lisinopril 10 MG Oral Tablet'
code "ACE inhibitor orders code 2": '29046' from "RxNorm" display 'lisinopril'
concept "ACE inhibitor orders codes": { "ACE inhibitor orders code 1", "ACE inhibitor orders code 2" }
code "Recent potassium results code": '2823-3' from "LOINC" display 'Potassium [Moles/volume] in Serum or Plasma'
code "Potassium results code": '2823-3' from "LOINC" display 'Potassium [Moles/volume] in Serum or Plasma'
context Patient
define "ACE inhibitor orders": [MedicationRequest] X where FHIRHelpers.ToConcept(X.medication as FHIR.CodeableConcept) ~ "ACE inhibitor orders codes" and X.status in { 'active' }
define "Recent potassium results Window": Interval[Now() - 6 months, Now()]
define "Recent potassium results": [Observation: "Recent potassium results code"] X where X.status in { 'final', 'amended', 'corrected' } and (X.effective as FHIR.dateTime) same or after start of "Recent potassium results Window" and (X.effective as FHIR.dateTime) same or before end of "Recent potassium results Window"
define "Potassium results": [Observation: "Potassium results code"] X where X.status in { 'final', 'amended', 'corrected' }
define "Latest potassium": Last("Potassium results" X sort by FHIRHelpers.ToDateTime(effective as FHIR.dateTime))
define "Latest potassium Value": FHIRHelpers.ToQuantity("Latest potassium".value as FHIR.Quantity)
define "Latest potassium Date": FHIRHelpers.ToDateTime(("Latest potassium".effective as FHIR.dateTime))
define "Check 1": exists "ACE inhibitor orders"
define "Check 2": not exists "Recent potassium results"
define Applicability: "Check 1" and "Check 2"
define CardSummary: 'Potassium not checked in six months on an ACE inhibitor'
define CardDetail: 'ACE inhibitors raise potassium. Order a basic metabolic panel. Last potassium on record: ' + Coalesce(ToString("Latest potassium Value".value), '?') + ' ' + Coalesce("Latest potassium Value".unit, '') + ' on ' + Coalesce(ToString("Latest potassium Date"), '?') + '.'
