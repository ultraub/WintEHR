# Part 2: from FHIR to DICOMweb and back (tutorial steps 8 to 13)
#
#   hurl --test --variables-file local.env 02-fhir-to-dicomweb.hurl
#
# Needs the dicom profile (dcm4chee). {{dicomweb}} is on loopback only, so
# run this on the machine that runs Docker.
#
# The hop: ImagingStudy.identifier holds "urn:oid:<StudyInstanceUID>". The
# bare UID, without "urn:oid:", is the key for QIDO-RS and WADO-RS.

# Step 8: the newest ImagingStudy, with its Endpoint
GET {{fhir}}/ImagingStudy?_count=1&_sort=-started&_include=ImagingStudy:endpoint
Accept: application/fhir+json
HTTP 200
[Asserts]
jsonpath "$.entry[0].resource.resourceType" == "ImagingStudy"
jsonpath "$.entry[0].resource.identifier[0].value" startsWith "urn:oid:"
[Captures]
patient_id: jsonpath "$.entry[0].resource.subject.reference" replace "Patient/" ""
series_uid: jsonpath "$.entry[0].resource.series[0].uid"
study_uid: jsonpath "$.entry[0].resource.identifier[0].value" replace "urn:oid:" ""

# Step 9: QIDO-RS, the same study seen from the archive. The PatientID check
# shows FHIR and the archive mean the same patient, not just the same UID.
GET {{dicomweb}}/studies?StudyInstanceUID={{study_uid}}
Accept: application/dicom+json
HTTP 200
[Asserts]
jsonpath "$" count == 1
jsonpath "$[0]['0020000D'].Value[0]" == "{{study_uid}}"
jsonpath "$[0]['00100020'].Value[0]" == "{{patient_id}}"

# Step 10a: the series in that study
GET {{dicomweb}}/studies/{{study_uid}}/series
Accept: application/dicom+json
HTTP 200
[Asserts]
jsonpath "$" count > 0
jsonpath "$[*]['0020000E'].Value[0]" contains "{{series_uid}}"

# Step 10b: the instances in the first series. Instance UIDs come from here,
# not from FHIR: the sample data mints its own SOP Instance UIDs.
GET {{dicomweb}}/studies/{{study_uid}}/series/{{series_uid}}/instances
Accept: application/dicom+json
HTTP 200
[Asserts]
jsonpath "$" count > 0
[Captures]
sop_uid: jsonpath "$[0]['00080018'].Value[0]"

# Step 11: WADO-RS metadata, no pixels
GET {{dicomweb}}/studies/{{study_uid}}/series/{{series_uid}}/metadata
Accept: application/dicom+json
HTTP 200
[Asserts]
jsonpath "$" count > 0
jsonpath "$[0]['00280010'].Value[0]" > 0

# Step 12a: WADO-RS, one frame rendered by the archive
GET {{dicomweb}}/studies/{{study_uid}}/series/{{series_uid}}/instances/{{sop_uid}}/frames/1/rendered
Accept: image/jpeg
HTTP 200
[Asserts]
header "Content-Type" contains "image/jpeg"
bytes count > 1000

# Step 12b: the same frame through WintEHR's own image route (PNG, windowed)
GET {{backend}}/api/dicom/studies/{{study_uid}}/series/{{series_uid}}/instances/{{sop_uid}}/image?window_center=300&window_width=600
HTTP 200
[Asserts]
header "Content-Type" contains "image/"

# Step 13: and back: WintEHR maps the DICOM study to a FHIR ImagingStudy
GET {{backend}}/api/dicom/studies/{{study_uid}}/fhir-imaging-study?patient_id={{patient_id}}
HTTP 200
[Asserts]
jsonpath "$.resourceType" == "ImagingStudy"
jsonpath "$.subject.reference" contains "{{patient_id}}"
