# Part 1: FHIR basics (tutorial steps 0 to 7)
#
#   hurl --test --variables-file local.env 01-fhir-basics.hurl
#
# Read-only. No ids are hard-coded: step 4 discovers a patient who has
# imaging, and later steps reuse it.

# Step 0: the stack is up
GET {{backend}}/api/health
HTTP 200

# Step 1: the capability statement
GET {{fhir}}/metadata
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "CapabilityStatement"
jsonpath "$.fhirVersion" == "4.0.1"

# Step 2a: how many patients?
GET {{fhir}}/Patient?_summary=count
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"
jsonpath "$.total" > 0

# Step 2b: the first five, only the elements we need
GET {{fhir}}/Patient?_count=5&_elements=name,birthDate,gender
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"
jsonpath "$.entry" count > 0
jsonpath "$.entry" count <= 5
[Captures]
first_patient_id: jsonpath "$.entry[0].resource.id"
first_family: jsonpath "$.entry[0].resource.name[0].family"

# Step 3a: search by family name. The name goes in a [QueryStringParams]
# section so Hurl encodes it (Synthea names can carry accents or
# apostrophes, and Tomcat refuses some raw characters in a URL). family is a
# prefix match, so ask for a big page to keep the patient on it.
GET {{fhir}}/Patient
Accept: application/fhir+json
[QueryStringParams]
family: {{first_family}}
_count: 100
HTTP 200
[Asserts]
jsonpath "$.entry[*].resource.id" contains "{{first_patient_id}}"

# Step 3b: read by logical id
GET {{fhir}}/Patient/{{first_patient_id}}
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Patient"
jsonpath "$.id" == "{{first_patient_id}}"

# Step 4: start from the data you need: the newest ImagingStudy
GET {{fhir}}/ImagingStudy?_count=1&_sort=-started
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.entry" count == 1
jsonpath "$.entry[0].resource.subject.reference" startsWith "Patient/"
[Captures]
patient_id: jsonpath "$.entry[0].resource.subject.reference" replace "Patient/" ""

# Step 5: $everything for that patient (an operation, not a search)
GET {{fhir}}/Patient/{{patient_id}}/$everything?_count=50
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"
jsonpath "$.entry" count > 0

# Step 6a: vital signs, newest first
GET {{fhir}}/Observation?patient={{patient_id}}&category=vital-signs&_sort=-date&_count=10
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"

# Step 6b: one code, written as system|code (the | is sent as %7C)
GET {{fhir}}/Observation?patient={{patient_id}}&code=http://loinc.org%7C8867-4&_count=5
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"

# Step 7: reports with their results pulled in by _include
GET {{fhir}}/DiagnosticReport?patient={{patient_id}}&_include=DiagnosticReport:result&_count=5
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "Bundle"
