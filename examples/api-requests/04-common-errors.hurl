# Part 3b: common errors, on purpose (tutorial step 15)
#
#   hurl --test --variables-file local.env 04-common-errors.hurl
#
# Every request here is expected to fail. Read the body before guessing:
# FHIR servers explain themselves in an OperationOutcome.

# A FHIR read of an id that does not exist: 404 with an OperationOutcome
GET {{fhir}}/Patient/does-not-exist-tutorial
Accept: application/fhir+json
HTTP 404
[Asserts]
jsonpath "$.resourceType" == "OperationOutcome"
jsonpath "$.issue[0].diagnostics" exists

# A misspelled resource type (Patients, not Patient): HAPI answers 404,
# "Unknown resource type"
GET {{fhir}}/Patients
Accept: application/fhir+json
HTTP 404
[Asserts]
jsonpath "$.resourceType" == "OperationOutcome"
jsonpath "$.issue[0].diagnostics" contains "Patients"

# An unknown search parameter: HAPI refuses it rather than ignoring it
GET {{fhir}}/Patient?favourite-colour=blue
Accept: application/fhir+json
HTTP 400
[Asserts]
jsonpath "$.resourceType" == "OperationOutcome"

# A study UID that is not a UID, through WintEHR's DICOM route: 400
# (validate_uid in backend/api/dicom/service.py)
GET {{backend}}/api/dicom/studies/not-a-uid/metadata
HTTP 400
[Asserts]
jsonpath "$.detail" contains "Invalid"

# QIDO-RS with no match: an empty answer, not a 404. DICOMweb allows either
# 204 No Content (what dcm4chee sends) or 200 with an empty array.
GET {{dicomweb}}/studies?StudyInstanceUID=2.25.1
Accept: application/dicom+json
HTTP *
[Asserts]
status >= 200
status <= 204
status != 201
status != 202
status != 203
body matches /^\s*(\[\s*\])?\s*$/
