library DiabetesScreeningReminder version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
codesystem "LOINC": 'http://loinc.org'
code "Hemoglobin A1c code": '4548-4' from "LOINC" display 'Hemoglobin A1c/Hemoglobin.total in Blood'
context Patient
define "Hemoglobin A1c Window": Interval[Now() - 1095 days, Now()]
define "Hemoglobin A1c": [Observation: "Hemoglobin A1c code"] X where (X.effective as FHIR.dateTime) same or after start of "Hemoglobin A1c Window" and (X.effective as FHIR.dateTime) same or before end of "Hemoglobin A1c Window"
define "Check 1": AgeInYears() >= 35
define "Check 2": not exists "Hemoglobin A1c"
define Applicability: "Check 1" and "Check 2"
define CardSummary: 'Diabetes screening is due'
define CardDetail: 'This patient is 35 or older and has no HbA1c result in the past three years. USPSTF recommends screening every three years.'
