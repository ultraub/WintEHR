# Part 3a: upload one DICOM file with STOW-RS (tutorial step 14)
#
#   python make_stow_sample.py
#   hurl --test --variables-file local.env --variables-file stow.env 03-stow-upload.hurl
#
# make_stow_sample.py writes a 64x64 synthetic image for the fake patient
# TUTORIAL^STOW, wraps it in a multipart/related body (stow-body.bin) and
# writes the new study UID and the boundary to stow.env. This is the only
# write in the tutorial, and it goes to your local dcm4chee only.
# Never point this collection at a server that holds real data.

# Step 14a: store
POST {{dicomweb}}/studies
Accept: application/dicom+json
Content-Type: multipart/related; type="application/dicom"; boundary={{stow_boundary}}
file,stow-body.bin;
HTTP 200
[Asserts]
jsonpath "$['00081199'].Value" count == 1

# Step 14b: find it again with QIDO-RS
GET {{dicomweb}}/studies?StudyInstanceUID={{stow_study_uid}}
Accept: application/dicom+json
HTTP 200
[Asserts]
jsonpath "$[0]['0020000D'].Value[0]" == "{{stow_study_uid}}"
jsonpath "$[0]['00100020'].Value[0]" == "TUTORIAL-STOW"

# Step 14c: send the same file again. dcm4chee de-duplicates by
# SOPInstanceUID, so a second store answers 200 and still names the instance.
POST {{dicomweb}}/studies
Accept: application/dicom+json
Content-Type: multipart/related; type="application/dicom"; boundary={{stow_boundary}}
file,stow-body.bin;
HTTP 200
[Asserts]
jsonpath "$['00081199'].Value" count == 1
jsonpath "$['00081198']" not exists
