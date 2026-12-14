library ZzSpikeElderlyMeds version '0.0.1'
using FHIR version '4.0.1'
include FHIRHelpers version '4.0.1' called FHIRHelpers
context Patient
define "ActiveMedications": [MedicationRequest] M where M.status = 'active'
define Applicability: AgeInYears() >= 65 and exists "ActiveMedications"
define CardSummary: 'Check the Beers Criteria before prescribing (' + ToString(Count("ActiveMedications")) + ' active medications)'
