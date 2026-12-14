library ZzSpikeDiabetesScreening version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "LOINC": 'http://loinc.org'
code "HbA1c": '4548-4' from "LOINC"
context Patient
define "A1cResults": [Observation: "HbA1c"] O where O.status in {'final', 'amended', 'corrected'}
define "RecentA1c": "A1cResults" O where (O.effective as FHIR.dateTime) after (Now() - 1095 days)
define Applicability: AgeInYears() >= 35 and not exists "RecentA1c"
define CardSummary: 'Diabetes screening is due'
