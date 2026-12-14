library ElderlyMedicationSafety version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
context Patient
define "Active medications": [MedicationRequest] X where X.status in { 'active' }
define "Check 1": AgeInYears() >= 65
define "Check 2": exists "Active medications"
define Applicability: "Check 1" and "Check 2"
define CardSummary: 'Check the Beers Criteria before prescribing'
define CardDetail: 'This patient is 65 or older and already takes medication. Check the new drug against the AGS Beers Criteria and the current list for interactions.'
