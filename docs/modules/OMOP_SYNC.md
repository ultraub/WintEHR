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
| Condition, Procedure, Observation, AllergyIntolerance | routed by concept domain (below) |
| MedicationRequest, MedicationAdministration, Immunization | `drug_exposure` (unless the domain says otherwise) |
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

## Ids, updates and deletes

- `sync.id_map` maps `(resource type, FHIR id, table, part)` to an integer
  OMOP id, so a re-run updates the same row. References (a condition's
  person, a drug's visit) resolve through it in any order.
- **Hourly:** each resource type is read with `_lastUpdated` since its
  watermark (`sync.watermark`) and upserted. Rows a resource no longer
  produces are removed in the same transaction.
- **Nightly** (`OMOP_RECONCILE_HOUR_UTC`): every FHIR id is compared with
  `sync.id_map`; rows whose resource is gone are deleted. A resource deleted
  in WintEHR therefore stays in OMOP until that night.
- `sync.run` logs every pass with per-type counts; `sync.unmapped` lists
  every code that found no standard concept.

## Not built yet

- MI-CDM imaging tables (`image_occurrence`, `image_feature`) from ImagingStudy.
- `location`, `note`, `device_exposure` from Device, `cost` / `payer_plan_period`.
- `condition_era`, `drug_era`, `dose_era`.
- A status page in the UI and a Command Center job for on-demand runs.
- Automated vocabulary download (see TODO above).
