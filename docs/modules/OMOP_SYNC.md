# OMOP sync (module `omop-sync`)

An optional worker that keeps an **OMOP CDM v5.4** database in step with the
FHIR data in HAPI. One way only: FHIR to OMOP. Nothing is written back.

> Synthetic data only, like the rest of WintEHR. This exists to teach how a
> FHIR record becomes OMOP rows, not to run research on real patients.

## Shape

| Piece | Where | Notes |
|---|---|---|
| Worker | `backend/omop_sync/`, compose service `omop-sync`, profile `omop` | Its own container (same image as the backend). `python -m omop_sync run` |
| Status API | `backend/api/omop_sync/router.py`, `GET /api/omop-sync/status` | Read-only; registered under module key `omop-sync` |
| Target | database `omop` in the stack's Postgres, or `OMOP_DATABASE_URL` | Schema `cdm` = CDM + vocabulary; schema `sync` = the worker's bookkeeping |
| CDM DDL | `backend/omop_sync/ddl/` | Official OHDSI v5.4 PostgreSQL DDL (Apache-2.0), unmodified. Foreign keys are not applied |

## Running it

```bash
# 1. Put an Athena vocabulary bundle where the worker can read it
#    (default ./data/omop_vocabulary, or set OMOP_VOCAB_DIR in .env)
# 2. Load it once (about ten minutes for a full bundle)
docker compose --profile prod --profile omop run --rm omop-sync python -m omop_sync load-vocab
# 3. Start the worker: first pass loads everything, then hourly
docker compose --profile prod --profile omop up -d --no-deps omop-sync
```

Other commands (same `run --rm omop-sync python -m omop_sync ...` form):
`sync [--full] [--types Patient,Condition]`, `reconcile`, `status`, `init`.

## The vocabulary

OMOP concept ids come from the OHDSI standardized vocabularies, distributed
by Athena (athena.ohdsi.org). A download needs an account and a manual
request, and parts are licensed (CPT4), so **the files are never committed**.
The bundle needs at least SNOMED, RxNorm, LOINC, CVX and UCUM for Synthea
data; add DICOM for imaging.

**TODO:** fetching and refreshing the bundle is manual. Automate it.

## How a resource becomes rows

| FHIR | OMOP |
|---|---|
| Patient | `person`, `death` |
| Practitioner / Organization | `provider` / `care_site` |
| Encounter | `visit_occurrence` |
| Condition, Procedure, Observation | routed by concept domain (below) |
| AllergyIntolerance | `observation`: the allergy kind (drug, food, environmental) as the concept, the allergen as the value; a code that is itself a Condition-domain concept goes to `condition_occurrence` |
| MedicationRequest, MedicationAdministration, Immunization | `drug_exposure` (unless the domain says otherwise) |
| ImagingStudy | MI-CDM `image_occurrence`, one row per series (below) |
| (derived) | `observation_period`: one per person, first to last event |

Rules worth knowing (all in `backend/omop_sync/transform.py`):

- **Domain routing.** A clinical event goes to the table of its *standard
  concept's domain*, which is the OMOP convention. A FHIR Condition coded
  with a SNOMED "finding" that OMOP classes as an Observation lands in
  `observation`. An unmapped code stays in the table its resource type
  suggests, with concept id 0 and the original code in `*_source_value`.
- **Standard concepts.** A code is looked up in the vocabulary and followed
  through `Maps to`. If it maps to several standard concepts the lowest id
  wins; that is deterministic, not clinical.
- **Panels.** An Observation with components (blood pressure) becomes one
  row per component.
- **Nothing invented.** Missing values stay NULL. The two exceptions are
  columns the CDM requires: a visit with no end ends when it starts, and a
  drug exposure with no end ends at start plus days of supply, or at start.
- **`entered-in-error`** resources produce no rows, and rows made from them
  earlier are removed.

## Imaging (MI-CDM)

The medical imaging extension (Park et al. 2024; reference implementation
`paulnagy/DICOM2OMOP`) adds two tables, created in schema `cdm` from
`backend/omop_sync/micdm/micdm.sql`. Sources and attribution are in
`backend/omop_sync/micdm/README.md`.

- **`image_occurrence`**: one row per ImagingStudy series, with the study
  and series UIDs, the series date, the body site and the modality.
- **Modality concepts** come from the reference implementation's custom
  DICOM concepts (`micdm/dicom_concepts.csv`, ids above 2.1 billion,
  non-standard). They are added after the vocabulary load unless the
  vocabulary already has DICOM concepts.
- **The procedure link.** `procedure_occurrence_id` is required. The image
  rows point at the procedure made from the FHIR Procedure with the same
  patient, visit, code and day when there is one; otherwise at a procedure
  row made from the study itself.
- **`wadors_uri`** is `OMOP_WADO_BASE_URL` + `/studies/<uid>/series/<uid>`
  when that is set, else the address on the study's Endpoint resource.
- **`image_feature`** is created and left empty. WintEHR has no findings
  derived from images: its imaging reports are narrative and the DICOM files
  are synthetic.

## Ids, updates and deletes

- `sync.id_map` maps `(resource type, FHIR id, table, part)` to an integer
  OMOP id, so a re-run updates the same row. References (a condition's
  person, a drug's visit) resolve through it in any order.
- **Paging** uses `_offset` in `_id` order and ends on an empty page, so it
  does not depend on the server honouring `_count` (HAPI caps a page at 500).
  A full pass compares what it read with HAPI's count and fails, without
  advancing the watermark, if it read less.
- **Hourly:** each resource type is read with `_lastUpdated` since its
  watermark (`sync.watermark`) and upserted. Rows a resource no longer
  produces are removed in the same transaction.
- **Nightly** (`OMOP_RECONCILE_HOUR_UTC`): every FHIR id is compared with
  `sync.id_map`; rows whose resource is gone are deleted. A resource deleted
  in WintEHR therefore stays in OMOP until that night.
- `sync.run` logs every pass with per-type counts; `sync.unmapped` lists
  every code that found no standard concept.

## Querying it

- **Role.** Set `OMOP_READER_PASSWORD` and the worker creates `omop_reader`.
  What keeps it read-only is its grants: SELECT on schemas `cdm` and `sync`
  and nothing else, plus CONNECT revoked from PUBLIC on the EHR's own
  database (`POSTGRES_DB`). It also gets `default_transaction_read_only`,
  a five-minute statement timeout and ten connections. On a shared Postgres
  server, control who may connect with `pg_hba.conf`; the worker never
  touches databases other than its own and the EHR's.
- **From outside.** The prod profile publishes no Postgres port (the dev
  profile publishes 5432). The optional `omop-db-proxy` service
  (`--profile omop-public`) publishes the server on `OMOP_DB_PUBLIC_PORT`
  (default 15432). **It exposes every role and database on that server,
  the stack's own superuser included, not only `omop_reader`.** Limit the
  port to named source addresses in the host firewall or cloud network
  rules before starting it. The connection is not encrypted unless Postgres
  is configured for TLS; this is synthetic data, and the allow-list is the
  control.
- CDM schema and vocabulary schema are both `cdm`.

## Not built yet

- `image_feature` rows (nothing in WintEHR to derive them from yet).
- `location`, `note`, `device_exposure` from Device, `cost` / `payer_plan_period`.
- `condition_era`, `drug_era`, `dose_era`.
- A status page in the UI and a Command Center job for on-demand runs.
- Automated vocabulary download (see TODO above).
