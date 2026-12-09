# First FHIR and DICOMweb Queries

**Audience**: students who have WintEHR running and want to talk to it
directly, request by request, before writing any code.

You will go from "the stack is up" to a rendered DICOM image in about an
hour, and you will see how a FHIR `ImagingStudy` and a study in the image
archive are the same thing seen from two sides. It assumes you know what an
HTTP request is and have heard of FHIR resources such as Patient and
Observation. No FHIR or DICOM experience beyond that.

Every step has its requests in [`examples/api-requests/`](../examples/api-requests/README.md),
so you can run the whole lesson at once and check your answers.

---

## What you'll do

1. **FHIR basics** (steps 0 to 7): ask the server what it supports, search,
   read, run an operation, and follow references between resources.
2. **FHIR to DICOMweb and back** (steps 8 to 13): take one `ImagingStudy`
   from FHIR, find the same study in the archive with QIDO-RS, pull its
   metadata and one rendered frame with WADO-RS, then map it back to FHIR.
3. **Writing and errors** (steps 14 and 15): upload one synthetic DICOM file
   with STOW-RS, then make the common mistakes on purpose and read what the
   servers say.

Nothing here changes patient data. The one write, in step 14, stores a 64x64
synthetic image for a fake patient in your local archive. Each time you rerun
`make_stow_sample.py` and upload again, another small study is added for
PatientID `TUTORIAL-STOW`. They stay until a clean redeploy
(`./deploy.sh --clean-first`), which also replaces the patients.

---

## Before you start

- **A running stack with imaging**: `./deploy.sh` (the `dicom` profile is on
  unless you passed `--skip-dicom`). See [DEPLOYMENT.md](DEPLOYMENT.md).
- **Hurl** 6.1 or later, to run the collection: `winget install hurl`,
  `brew install hurl`, or a binary from the Hurl releases page. Or use the VS Code REST Client
  extension with `first-queries.http`.
- **Python 3 with pydicom 3 or later**, for step 14 only. The script runs on
  your machine, not in a container: `pip install "pydicom>=3"`.

The base URLs, as a dev deploy publishes them:

| Name | Default | What it is |
|---|---|---|
| `fhir` | `http://localhost:8888/fhir` | HAPI FHIR, the FHIR store |
| `backend` | `http://localhost:8000` | The WintEHR backend (Swagger at `/docs`) |
| `dicomweb` | `http://localhost:8080/dcm4chee-arc/aets/DCM4CHEE/rs` | The dcm4chee archive's DICOMweb API |

```bash
cd examples/api-requests
cp local.env.example local.env
hurl --test --variables-file local.env 01-fhir-basics.hurl 02-fhir-to-dicomweb.hurl 04-common-errors.hurl
```

Step 14 has its own command, below.

Three things to know up front:

- **dcm4chee listens on loopback only.** `dicomweb` works only on the machine
  running Docker. On a shared server, use an SSH tunnel to port 8080.
- **The other dev ports are open to the network.** The dev profile publishes
  HAPI (8888), the backend (8000), PostgreSQL (5432), Redis (6379) and the
  frontend (3000) on every interface of the host. On a shared or cloud host,
  block them at the network or cloud firewall (a host firewall such as ufw
  does not stop ports that Docker publishes), or use the prod profile, which
  publishes only 80 and 443.
- **Ids change on a clean redeploy.** `./deploy.sh --clean-first` wipes the
  data and Synthea generates new patients, so the collection never hard-codes
  an id. It finds a patient who has imaging and carries that id from request
  to request.

**Tokens.** The default training stack needs no token for anything here.
For when you meet a stricter deployment, two things to know:

- `fhir` above is HAPI's own port, 8888, which only the dev profile
  publishes. A request to it goes straight to HAPI and never passes through
  WintEHR, so no WintEHR setting (`JWT_ENABLED`, `SMART_ENABLED`,
  `SMART_ALLOW_UNPROTECTED`) protects it. Do not expose that port.
- WintEHR's protected FHIR path is its own proxy, `{{backend}}/fhir/R4/...`
  (nginx serves it at `/fhir/R4/` in the prod profile). With the SMART
  middleware on (`SMART_ENABLED`, which follows `JWT_ENABLED=true` unless set
  on its own), a write there needs a SMART access token, and so does a read
  once `SMART_ALLOW_UNPROTECTED=false`. `metadata` stays public. A token from
  `POST /api/auth/login` is a WintEHR login token, not a SMART token, and the
  middleware refuses it with a 401. SMART tokens come from the OAuth flow in
  [`backend/api/smart/CLAUDE.md`](../backend/api/smart/CLAUDE.md).

---

## Part 1: FHIR basics

### Step 0: is it up?

`GET {{backend}}/api/health` returns 200 with `status` and a count of the
routers that loaded. If `status` is `degraded`, `routers.failed` names the
routers that did not load; if the DICOM router is one of them, the requests
to `/api/dicom/...` (WintEHR's image route in step 12, and step 13) will not
work.

### Step 1: the capability statement

`GET {{fhir}}/metadata` with `Accept: application/fhir+json`.

Look for `resourceType: CapabilityStatement` and `fhirVersion: 4.0.1`. Under
`rest[0].resource` is every resource type the server supports, with its search
parameters. This is the server's own manual.

**Try it**: find `ImagingStudy` in the list and read its `searchParam` names.

### Step 2: count and list patients

`GET {{fhir}}/Patient?_summary=count` returns a `Bundle` with `total` and no
entries.
`GET {{fhir}}/Patient?_count=5&_elements=name,birthDate,gender` returns the
first five, trimmed to three elements.

A search always returns a `Bundle`; the matches are in `entry[].resource`.

### Step 3: search versus read

`GET {{fhir}}/Patient?family=<name>` is a search: a `Bundle`, maybe empty.
`GET {{fhir}}/Patient/<id>` is a read: one resource, or 404. The id is the
server's logical id, not an MRN.

### Step 4: start from the data you need

Not every synthetic patient has imaging, so start from the images:
`GET {{fhir}}/ImagingStudy?_count=1&_sort=-started`. The study's
`subject.reference` is `Patient/<id>`; that id is the patient for the rest of
the lesson. If the Bundle has no `entry`, this population has no imaging:
redeploy with more patients (`deployment.patient_count` in `config.yaml`; see
[CONFIGURATION.md](CONFIGURATION.md)).

### Step 5: `$everything`

`GET {{fhir}}/Patient/<id>/$everything?_count=50`. A `$` marks an operation,
not a search. It returns the patient's whole compartment, page by page. Heavy
on a real server; fine here.

### Step 6: Observations

`GET {{fhir}}/Observation?patient=<id>&category=vital-signs&_sort=-date&_count=10`,
then narrow to one code: `code=http://loinc.org|8867-4` (heart rate; send the
`|` as `%7C`). A token search names the code system and the code.

### Step 7: DiagnosticReport and `_include`

`GET {{fhir}}/DiagnosticReport?patient=<id>&_include=DiagnosticReport:result`
returns the reports and, in the same Bundle, the Observations they point to.

---

## Part 2: from FHIR to DICOMweb and back

### Step 8: the ImagingStudy

`GET {{fhir}}/ImagingStudy?_count=1&_sort=-started&_include=ImagingStudy:endpoint`.

The study has `series[]`, each with a `uid` and a modality, and an
`identifier` whose value starts with `urn:oid:`. `_include` also brings back
the study's `Endpoint`. On a real server `Endpoint.address` says where the
DICOMweb service is; here the sample data script points it at a WintEHR path
that does not answer, so use `{{dicomweb}}` instead.

That identifier is the hop. A DICOM UID is an OID, and FHIR writes an OID as a
URI, so `ImagingStudy.identifier` carries the DICOM StudyInstanceUID as
`urn:oid:<StudyInstanceUID>`. DICOM itself only allows digits and dots in a
UID, so the archive knows the same study by the bare UID: drop `urn:oid:` and
you have the key for every QIDO-RS and WADO-RS request below. A matching UID
tells you the archive has a study with that key. It does not by itself tell
you it is the right patient's study, so step 9 also checks PatientID
(`00100020`) against the FHIR Patient id from `subject.reference`. When both
match, FHIR and the archive are describing the same study for the same
patient.

### Step 9: QIDO-RS, the same study seen from the archive

`GET {{dicomweb}}/studies?StudyInstanceUID=<uid>` with
`Accept: application/dicom+json`.

The reply is DICOM JSON: keys are tags such as `0020000D`
(StudyInstanceUID) and `00100020` (PatientID), each with a `vr` and a
`Value` array. In this sandbox PatientID is the FHIR Patient id.

### Step 10: series and instances

`GET {{dicomweb}}/studies/<uid>/series`, then
`.../series/<series uid>/instances`. Take instance UIDs (tag `00080018`)
from here, not from FHIR: the sample data generator mints its own SOP
Instance UIDs, so the instance UIDs in FHIR do not exist in the archive.
Study and series UIDs do match.

### Step 11: WADO-RS metadata

`GET {{dicomweb}}/studies/<uid>/series/<series uid>/metadata`: every header,
no pixels. Rows (`00280010`) and Columns (`00280011`) give the image size.

### Step 12: one rendered frame

`GET {{dicomweb}}/studies/<uid>/series/<series uid>/instances/<sop uid>/frames/1/rendered`
with `Accept: image/jpeg`. The archive turns the 16-bit pixels into a JPEG,
using the window stored in the header. Add `?window=300,600,linear` to pick
your own (center, width, function).

Compare WintEHR's own image route, which takes the window as two parameters:
`GET {{backend}}/api/dicom/studies/<uid>/series/<series uid>/instances/<sop uid>/image?window_center=300&window_width=600`.
The window picks which pixel values run from black to white. The synthetic
pixels are not Hounsfield units, so a CT preset such as 40/400 washes them
out; try other values.

The REST Client extension shows the image inline. With Hurl, step 12a is
request 6 of `02-fhir-to-dicomweb.hurl`; this runs up to it and saves its
answer:

```bash
hurl --variables-file local.env --to-entry 6 --output frame.jpg 02-fhir-to-dicomweb.hurl
```

### Step 13: and back to FHIR

`GET {{backend}}/api/dicom/studies/<uid>/fhir-imaging-study?patient_id=<id>`
builds an `ImagingStudy` from what the archive knows. The patient is the
exception: `subject` is the `patient_id` you pass, not read from the archive.
Put it next to step 8: which fields survive the round trip, and which exist
only on one side?

---

## Part 3: writing and errors

### Step 14: STOW-RS

```bash
python make_stow_sample.py
hurl --test --variables-file local.env --variables-file stow.env 03-stow-upload.hurl
```

`make_stow_sample.py` writes a 64x64 image for the fake patient
`TUTORIAL^STOW` (PatientID `TUTORIAL-STOW`) with fresh UIDs, and wraps it in
a `multipart/related` body. STOW-RS is a `POST {{dicomweb}}/studies` with
`Content-Type: multipart/related; type="application/dicom"; boundary=...`.
The reply lists what was stored (`00081199`, ReferencedSOPSequence). A QIDO
search then finds the new study. Sending the same file again is safe: the
archive de-duplicates by SOP Instance UID.

The same upload with curl:

```bash
DICOMWEB=http://localhost:8080/dcm4chee-arc/aets/DCM4CHEE/rs
curl -X POST "$DICOMWEB/studies" \
  -H 'Accept: application/dicom+json' \
  -H 'Content-Type: multipart/related; type="application/dicom"; boundary=WINTEHRTUTORIALBOUNDARY' \
  --data-binary @stow-body.bin
```

### Step 15: common errors, on purpose

`04-common-errors.hurl` makes five of these mistakes; try the others by hand,
except the last row: with the SMART middleware off, as on the default stack,
that write goes through and changes data. Read the response body each time
before you guess.

| Mistake | What you get | Fix |
|---|---|---|
| Read an id that does not exist | 404 with an `OperationOutcome`; read `issue[].diagnostics` | Search first, then read an id from the results |
| Misspell the resource type (`/Patients`) | 404 with an `OperationOutcome` (HAPI: unknown resource type) | Resource types are singular and case-sensitive |
| Unknown search parameter | 400 from HAPI, naming the parameter | Check the capability statement (step 1) |
| Put `urn:oid:...` straight into a DICOMweb URL | No match, or an error from the archive | Strip the prefix; DICOM UIDs are digits and dots |
| A study UID that is not a UID, on `/api/dicom/...` | 400 from WintEHR | Same |
| QIDO search that matches nothing | An empty answer (204 No Content, or 200 with `[]`), not 404 | An empty result is a valid answer |
| DICOMweb base URL missing `/rs` or the trailing segment | 404 from the archive | Copy the base from `local.env.example` |
| `localhost:8080` refused | Connection error | The stack ran with `--skip-dicom`, dcm4chee is still starting, or you are not on the Docker host |
| `/api/dicom/...` gives 503 | A fetch failure; the detail quotes the archive's answer or the connection error | Read the detail: dcm4chee still starting (wait and retry), the stack ran with `--skip-dicom`, or the archive refused the request (often a wrong UID) |
| Instance UIDs from FHIR not found in the archive | 404 from the archive; 503 through `/api/dicom/...` | Take instance UIDs from QIDO (step 10) |
| Following a `Bundle.link` `next` URL | Nothing answers: HAPI writes paging links with its public base (`https://localhost/fhir/R4` in dev) | Keep the `_getpages` query and send it to `{{fhir}}` |
| A write to `{{backend}}/fhir/R4/...` gets 401 | `WWW-Authenticate: Bearer`, with `error_description` saying why | The SMART middleware is on. Send a SMART access token; a login token from `/api/auth/login` is refused too |

These are the answers a dev deploy gave, except the connection refused row
and, in the 503 row, every cause but a wrong UID, which are read from the code
(the last row needs the SMART middleware on). If yours differs,
the body will tell you why.

---

## Where to go next

- Point a DICOMweb viewer at the same `dicomweb` base and open the study you
  found in step 9.
- Write CDS logic over the same FHIR data: [STUDENT_CQL_PRIMER.md](STUDENT_CQL_PRIMER.md).
- Browse the archive visually in the dcm4chee UI at
  `http://localhost:8080/dcm4chee-arc/ui2`.

## Resources

- FHIR R4 REST API: https://hl7.org/fhir/R4/http.html
- FHIR search: https://hl7.org/fhir/R4/search.html
- `Patient/$everything`: https://hl7.org/fhir/R4/patient-operation-everything.html
- ImagingStudy: https://hl7.org/fhir/R4/imagingstudy.html
- DICOMweb overview: https://www.dicomstandard.org/using/dicomweb
- DICOM PS3.18 (web services): https://dicom.nema.org/medical/dicom/current/output/html/part18.html
- Hurl: https://hurl.dev

Synthetic data only. Never point these requests at a server that holds real
patient data.
