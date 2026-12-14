library A1cPoorControl version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "LOINC": 'http://loinc.org'
code "Hemoglobin A1c code": '4548-4' from "LOINC" display 'Hemoglobin A1c/Hemoglobin.total in Blood'
context Patient
define "Hemoglobin A1c": [Observation: "Hemoglobin A1c code"] X where X.status in { 'final', 'amended', 'corrected' }
define "Latest Hemoglobin A1c": Last("Hemoglobin A1c" X sort by FHIRHelpers.ToDateTime(effective as FHIR.dateTime))
define "Latest Hemoglobin A1c Value": FHIRHelpers.ToQuantity("Latest Hemoglobin A1c".value as FHIR.Quantity)
define "Latest Hemoglobin A1c Date": FHIRHelpers.ToDateTime(("Latest Hemoglobin A1c".effective as FHIR.dateTime))
define "Check 1": "Latest Hemoglobin A1c Value" is not null and "Latest Hemoglobin A1c Value".value >= 9
define Applicability: "Check 1"
define CardSummary: 'HbA1c is 9% or above'
define CardDetail: 'The most recent HbA1c is at or above 9%. Review the regimen, adherence and follow-up interval.'
