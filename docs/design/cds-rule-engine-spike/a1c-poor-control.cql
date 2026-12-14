library ZzSpikeA1cPoorControl version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "LOINC": 'http://loinc.org'
code "HbA1c": '4548-4' from "LOINC"
context Patient
define "A1cResults": [Observation: "HbA1c"] O where O.status in {'final', 'amended', 'corrected'}
define "LatestA1c": Last("A1cResults" O sort by FHIRHelpers.ToDateTime(effective as FHIR.dateTime))
define "LatestA1cValue": ("LatestA1c".value as FHIR.Quantity)
define Applicability: "LatestA1cValue" is not null and ("LatestA1cValue".value as FHIR.decimal) >= 9
define CardSummary: 'Poorly controlled diabetes: HbA1c ' + ToString(("LatestA1cValue".value as FHIR.decimal).value) + '%'
