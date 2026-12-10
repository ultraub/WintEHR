"""FHIR -> OMOP transforms are pure, so they are tested with a fake vocabulary."""

from datetime import date, datetime
from decimal import Decimal

from omop_sync.transform import (
    TYPE_EHR, TYPE_EHR_ADMINISTRATION, TYPE_EHR_PRESCRIPTION, Context, Ref,
    codings_in, condition, encounter, immunization, medication_request,
    observation, parse_dt, patient, procedure,
)
from omop_sync.vocab import Concept

SNOMED, LOINC, RXNORM, CVX, UCUM = (
    "http://snomed.info/sct", "http://loinc.org",
    "http://www.nlm.nih.gov/research/umls/rxnorm", "http://hl7.org/fhir/sid/cvx",
    "http://unitsofmeasure.org")

# (system, code) -> (standard id, source id, domain)
VOCAB = {
    (SNOMED, "44054006"): (201826, 201826, "Condition"),       # type 2 diabetes
    (SNOMED, "160903007"): (4000001, 4000001, "Observation"),  # full-time employment (finding)
    (SNOMED, "430193006"): (4000002, 4000002, "Procedure"),
    (LOINC, "8480-6"): (3004249, 3004249, "Measurement"),      # systolic
    (LOINC, "8462-4"): (3012888, 3012888, "Measurement"),      # diastolic
    (LOINC, "85354-9"): (0, 40758413, None),                   # BP panel: no standard mapping
    (LOINC, "2339-0"): (3004501, 3004501, "Measurement"),      # glucose
    (LOINC, "72166-2"): (4000003, 4000003, "Observation"),     # smoking status
    (SNOMED, "8517006"): (4000004, 4000004, "Observation"),    # ex-smoker
    (RXNORM, "860975"): (40163924, 40163924, "Drug"),
    (CVX, "140"): (40213154, 40213154, "Drug"),
    (UCUM, "mm[Hg]"): (8876, 8876, "Unit"),
    (UCUM, "mg/dL"): (8840, 8840, "Unit"),
}


def lookup(system, code, display=None):
    standard, source, domain = VOCAB.get((system, code), (0, 0, None))
    return Concept(standard, source, domain, code, system, display)


def ctx(medications=None):
    return Context(lookup, medications)


def cc(system, code, display=None):
    return {"coding": [{"system": system, "code": code, "display": display}], "text": display}


PERSON = Ref("Patient", "p1", "person")
VISIT = Ref("Encounter", "e1", "visit_occurrence")


def test_dates_keep_the_time_as_written():
    assert parse_dt("2024-03-05T14:30:00-05:00") == datetime(2024, 3, 5, 14, 30)
    assert parse_dt("2024-03-05T14:30:00Z") == datetime(2024, 3, 5, 14, 30)
    assert parse_dt("2024-03") == datetime(2024, 3, 1)
    assert parse_dt("1987") == datetime(1987, 1, 1)
    assert parse_dt("not a date") is None and parse_dt(None) is None


def test_patient_becomes_person_with_race_ethnicity_and_death():
    race = {"url": "http://hl7.org/fhir/us/core/StructureDefinition/us-core-race", "extension": [
        {"url": "ombCategory", "valueCoding": {"code": "2054-5", "display": "Black or African American"}}]}
    eth = {"url": "http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity", "extension": [
        {"url": "ombCategory", "valueCoding": {"code": "2186-5", "display": "Not Hispanic or Latino"}}]}
    rows = patient({"id": "p1", "gender": "female", "birthDate": "1970-02-03", "extension": [race, eth],
                    "deceasedDateTime": "2020-05-06T10:00:00Z"}, ctx())
    person, death = rows
    assert person.table == "person" and person.key == PERSON
    v = person.values
    assert (v["gender_concept_id"], v["year_of_birth"], v["month_of_birth"], v["day_of_birth"]) == (8532, 1970, 2, 3)
    assert (v["race_concept_id"], v["ethnicity_concept_id"]) == (8516, 38003564)
    assert death.table == "death" and death.values["death_date"] == date(2020, 5, 6)
    assert death.values["person_id"] == PERSON


def test_patient_without_birth_date_is_skipped_and_counted():
    c = ctx()
    assert patient({"id": "p2", "gender": "male"}, c) == []
    assert sum(c.skipped.values()) == 1


def test_unknown_gender_and_race_stay_zero_not_guessed():
    v = patient({"id": "p3", "gender": "other", "birthDate": "1990"}, ctx())[0].values
    assert (v["gender_concept_id"], v["race_concept_id"], v["month_of_birth"], v["birth_datetime"]) == (0, 0, None, None)


def test_encounter_maps_class_and_requires_an_end():
    row = encounter({"id": "e1", "subject": {"reference": "Patient/p1"}, "class": {"code": "EMER"},
                     "period": {"start": "2024-01-01T08:00:00Z"},
                     "participant": [{"individual": {"reference": "Practitioner/d1"}}],
                     "serviceProvider": {"reference": "Organization/o1"}}, ctx())[0]
    v = row.values
    assert row.key == VISIT and v["visit_concept_id"] == 9203 and v["visit_type_concept_id"] == TYPE_EHR
    assert v["visit_end_date"] == v["visit_start_date"] == date(2024, 1, 1)
    assert v["provider_id"] == Ref("Practitioner", "d1", "provider")
    assert v["care_site_id"] == Ref("Organization", "o1", "care_site")


def test_condition_goes_to_condition_occurrence():
    row = condition({"id": "c1", "subject": {"reference": "Patient/p1"}, "encounter": {"reference": "Encounter/e1"},
                     "code": cc(SNOMED, "44054006"), "onsetDateTime": "2019-04-01T00:00:00Z",
                     "abatementDateTime": "2020-04-01T00:00:00Z"}, ctx())[0]
    assert row.table == "condition_occurrence"
    v = row.values
    assert (v["condition_concept_id"], v["condition_source_value"], v["condition_source_concept_id"]) == (201826, "44054006", 201826)
    assert v["person_id"] == PERSON and v["visit_occurrence_id"] == VISIT
    assert v["condition_end_date"] == date(2020, 4, 1)


def test_condition_with_an_observation_domain_code_is_routed_to_observation():
    row = condition({"id": "c2", "subject": {"reference": "Patient/p1"}, "code": cc(SNOMED, "160903007"),
                     "recordedDate": "2021-01-01"}, ctx())[0]
    assert row.table == "observation" and row.values["observation_concept_id"] == 4000001
    assert row.key == Ref("Condition", "c2", "observation")


def test_unmapped_code_stays_in_its_default_table_with_concept_zero_and_is_recorded():
    c = ctx()
    row = condition({"id": "c3", "subject": {"reference": "Patient/p1"}, "code": cc("http://local", "X1", "Local thing"),
                     "recordedDate": "2021-01-01"}, c)[0]
    assert row.table == "condition_occurrence"
    assert (row.values["condition_concept_id"], row.values["condition_source_value"]) == (0, "X1")
    assert c.unmapped == {("http://local", "X1", "Condition"): ["Local thing", 1]}


def test_entered_in_error_produces_no_rows():
    assert condition({"id": "c4", "subject": {"reference": "Patient/p1"}, "code": cc(SNOMED, "44054006"),
                      "recordedDate": "2021-01-01",
                      "verificationStatus": {"coding": [{"code": "entered-in-error"}]}}, ctx()) == []


def test_blood_pressure_panel_becomes_one_measurement_per_component():
    rows = observation({
        "id": "o1", "subject": {"reference": "Patient/p1"}, "effectiveDateTime": "2024-02-02T09:00:00Z",
        "category": [{"coding": [{"code": "vital-signs"}]}], "code": cc(LOINC, "85354-9"),
        "component": [
            {"code": cc(LOINC, "8480-6"), "valueQuantity": {"value": 128, "unit": "mm[Hg]", "system": UCUM, "code": "mm[Hg]"}},
            {"code": cc(LOINC, "8462-4"), "valueQuantity": {"value": 82.5, "unit": "mm[Hg]", "system": UCUM, "code": "mm[Hg]"}},
        ]}, ctx())
    assert [r.table for r in rows] == ["measurement", "measurement"]
    assert [r.key.part for r in rows] == ["c0", "c1"]
    assert [r.values["value_as_number"] for r in rows] == [Decimal("128"), Decimal("82.5")]
    assert rows[0].values["unit_concept_id"] == 8876 and rows[0].values["unit_source_value"] == "mm[Hg]"


def test_lab_value_with_reference_range():
    row = observation({"id": "o2", "subject": {"reference": "Patient/p1"}, "effectiveDateTime": "2024-02-02",
                       "category": [{"coding": [{"code": "laboratory"}]}], "code": cc(LOINC, "2339-0"),
                       "valueQuantity": {"value": 101, "unit": "mg/dL", "system": UCUM, "code": "mg/dL"},
                       "referenceRange": [{"low": {"value": 70}, "high": {"value": 99}}]}, ctx())[0]
    v = row.values
    assert row.table == "measurement" and row.key.part == ""
    assert (v["value_as_number"], v["range_low"], v["range_high"], v["unit_concept_id"]) == (101, 70, 99, 8840)


def test_coded_answer_goes_to_observation_with_value_concept():
    row = observation({"id": "o3", "subject": {"reference": "Patient/p1"}, "effectiveDateTime": "2024-02-02",
                       "category": [{"coding": [{"code": "social-history"}]}], "code": cc(LOINC, "72166-2"),
                       "valueCodeableConcept": cc(SNOMED, "8517006", "Ex-smoker")}, ctx())[0]
    assert row.table == "observation"
    assert (row.values["value_as_concept_id"], row.values["value_as_string"]) == (4000004, "Ex-smoker")


def test_medication_request_uses_the_referenced_medication_and_computes_an_end():
    meds = {"m1": {"id": "m1", "code": cc(RXNORM, "860975")}}
    row = medication_request({
        "id": "mr1", "subject": {"reference": "Patient/p1"}, "authoredOn": "2024-03-01T00:00:00Z",
        "medicationReference": {"reference": "Medication/m1"},
        "requester": {"reference": "Practitioner/d1"},
        "dosageInstruction": [{"text": "1 tablet twice daily"}],
        "dispenseRequest": {"numberOfRepeatsAllowed": 2, "quantity": {"value": 60},
                            "expectedSupplyDuration": {"value": 30, "unit": "days", "code": "d"}}}, ctx(meds))[0]
    v = row.values
    assert row.table == "drug_exposure" and v["drug_concept_id"] == 40163924
    assert v["drug_type_concept_id"] == TYPE_EHR_PRESCRIPTION
    assert (v["days_supply"], v["refills"], v["quantity"], v["sig"]) == (30, 2, 60, "1 tablet twice daily")
    assert v["drug_exposure_end_date"] == date(2024, 3, 31) and v["verbatim_end_date"] is None
    assert v["provider_id"] == Ref("Practitioner", "d1", "provider")


def test_medication_without_supply_ends_on_its_start_date():
    v = medication_request({"id": "mr2", "subject": {"reference": "Patient/p1"}, "authoredOn": "2024-03-01",
                            "medicationCodeableConcept": cc(RXNORM, "860975")}, ctx())[0].values
    assert v["drug_exposure_end_date"] == v["drug_exposure_start_date"] == date(2024, 3, 1)


def test_immunization_is_a_drug_exposure_administration():
    row = immunization({"id": "i1", "patient": {"reference": "Patient/p1"}, "vaccineCode": cc(CVX, "140"),
                        "occurrenceDateTime": "2023-10-01T00:00:00Z", "status": "completed"}, ctx())[0]
    assert row.table == "drug_exposure" and row.values["drug_type_concept_id"] == TYPE_EHR_ADMINISTRATION


def test_procedure_period():
    row = procedure({"id": "pr1", "subject": {"reference": "Patient/p1"}, "code": cc(SNOMED, "430193006"),
                     "performedPeriod": {"start": "2024-01-01T10:00:00Z", "end": "2024-01-01T10:30:00Z"}}, ctx())[0]
    assert row.table == "procedure_occurrence" and row.values["procedure_end_datetime"] == datetime(2024, 1, 1, 10, 30)


def test_source_values_are_clipped_to_the_cdm_column_width():
    row = condition({"id": "c5", "subject": {"reference": "Patient/p1"}, "code": cc("http://local", "X" * 80),
                     "recordedDate": "2021-01-01"}, ctx())[0]
    assert len(row.values["condition_source_value"]) == 50


def test_codings_in_finds_codes_and_quantity_units_anywhere():
    found = set(codings_in({"code": cc(LOINC, "2339-0"),
                            "component": [{"valueQuantity": {"value": 1, "system": UCUM, "code": "mg/dL"}}]}))
    assert {(LOINC, "2339-0"), (UCUM, "mg/dL")} <= found


# ---------------------------------------------------------------- MI-CDM

from omop_sync.transform import imaging_study  # noqa: E402

DCM = "http://dicom.nema.org/resources/ontology/DCM"
CID29 = "http://dicom.nema.org/medical/dicom/current/output/chtml/part16/sect_CID_29.html"
VOCAB.update({
    (DCM, "CT"): (0, 2128009190, "Measurement"),     # MI-CDM DICOM concepts are non-standard
    (CID29, "CR"): (0, 2128009189, "Measurement"),
    (SNOMED, "51185008"): (4000010, 4000010, "Spec Anatomic Site"),
    (SNOMED, "399208008"): (4000011, 4000011, "Procedure"),
})


def study(**overrides):
    base = {
        "id": "s1", "subject": {"reference": "Patient/p1"}, "encounter": {"reference": "Encounter/e1"},
        "started": "2022-09-23T23:50:38+00:00", "status": "available",
        "identifier": [{"system": "urn:ietf:rfc:3986", "value": "urn:oid:1.2.840.1"}],
        "endpoint": [{"reference": "Endpoint/ep1"}],
        "procedureCode": [cc(SNOMED, "399208008", "Plain chest X-ray")],
        "series": [
            {"uid": "1.2.840.1.1", "modality": {"system": CID29, "code": "CR"},
             "bodySite": {"system": SNOMED, "code": "51185008"}, "started": "2022-09-24T00:10:00+00:00"},
            {"uid": "1.2.840.1.2", "modality": {"system": DCM, "code": "CT"}},
        ]}
    base.update(overrides)
    return base


def test_imaging_study_becomes_one_image_occurrence_per_series():
    c = Context(lookup, endpoints={"ep1": {"address": "http://host/dicom/studies/x/metadata"}})
    procedure_row, first, second = imaging_study(study(), c)
    own = Ref("ImagingStudy", "s1", "procedure_occurrence")
    assert procedure_row.table == "procedure_occurrence" and procedure_row.key == own
    assert procedure_row.values["procedure_concept_id"] == 4000011
    assert first.table == "image_occurrence" and first.key == Ref("ImagingStudy", "s1", "image_occurrence", "1.2.840.1.1")
    v = first.values
    assert (v["image_study_uid"], v["image_series_uid"]) == ("1.2.840.1", "1.2.840.1.1")
    assert (v["modality_concept_id"], v["anatomic_site_concept_id"]) == (2128009189, 4000010)
    assert v["procedure_occurrence_id"] == own and v["person_id"] == PERSON and v["visit_occurrence_id"] == VISIT
    assert v["image_occurrence_date"] == date(2022, 9, 24)          # the series' own start
    assert v["wadors_uri"] == "http://host/dicom/studies/x/metadata"  # as the Endpoint records it
    assert second.values["modality_concept_id"] == 2128009190
    assert second.values["anatomic_site_concept_id"] is None and second.values["image_occurrence_date"] == date(2022, 9, 23)


def test_configured_wado_base_builds_a_series_url():
    c = Context(lookup, wado_base_url="https://pacs.example.org/dicom-web/")
    rows = imaging_study(study(), c)
    assert rows[1].values["wadors_uri"] == "https://pacs.example.org/dicom-web/studies/1.2.840.1/series/1.2.840.1.1"


def test_unknown_modality_is_zero_and_recorded():
    c = ctx()
    rows = imaging_study(study(series=[{"uid": "1.9", "modality": {"system": DCM, "code": "ZZ", "display": "Odd"}}]), c)
    assert rows[1].values["modality_concept_id"] == 0
    assert (DCM, "ZZ", "ImagingStudy.modality") in c.unmapped


def test_study_without_a_uid_is_skipped():
    c = ctx()
    assert imaging_study(study(identifier=[]), c) == [] and sum(c.skipped.values()) == 1


# ---------------------------------------------------------------- allergies

from omop_sync.transform import allergy  # noqa: E402

VOCAB.update({
    (RXNORM, "7980"): (1728416, 1728416, "Drug"),            # penicillin G, a Drug-domain ingredient
    (SNOMED, "91936005"): (4051462, 4051462, "Condition"),    # allergy to penicillin (disorder)
    (SNOMED, "111088007"): (4000020, 4000020, "Observation"), # latex (substance), observation domain here
    (SNOMED, "416098002"): (439224, 439224, "Observation"),   # allergy to drug
    (SNOMED, "414285001"): (4188027, 4188027, "Observation"), # allergy to food
    (SNOMED, "426232007"): (4144450, 4144450, "Observation"), # environmental allergy
    (SNOMED, "420134006"): (4172024, 4172024, "Observation"), # propensity to adverse reaction
})


def test_a_drug_allergy_is_an_observation_never_a_drug_exposure():
    row = allergy({"id": "a1", "patient": {"reference": "Patient/p1"}, "category": ["medication"],
                   "code": cc(RXNORM, "7980", "Penicillin G"), "recordedDate": "2020-01-01"}, ctx())[0]
    assert row.table == "observation"
    v = row.values
    assert v["observation_concept_id"] == 439224          # allergy to drug
    assert v["value_as_concept_id"] == 1728416            # the allergen
    assert v["observation_source_value"] == "7980" and v["value_as_string"] == "Penicillin G"


def test_allergy_category_picks_the_kind():
    env = allergy({"id": "a2", "patient": {"reference": "Patient/p1"}, "category": ["environment"],
                   "code": cc(SNOMED, "111088007", "Latex"), "recordedDate": "2020-01-01"}, ctx())[0]
    assert (env.table, env.values["observation_concept_id"], env.values["value_as_concept_id"]) == ("observation", 4144450, 4000020)
    none = allergy({"id": "a3", "patient": {"reference": "Patient/p1"},
                    "code": cc(SNOMED, "111088007", "Latex"), "recordedDate": "2020-01-01"}, ctx())[0]
    assert none.values["observation_concept_id"] == 4172024


def test_an_allergy_coded_as_a_disorder_is_a_condition():
    row = allergy({"id": "a4", "patient": {"reference": "Patient/p1"}, "category": ["medication"],
                   "code": cc(SNOMED, "91936005", "Allergy to penicillin"), "recordedDate": "2020-01-01"}, ctx())[0]
    assert row.table == "condition_occurrence" and row.values["condition_concept_id"] == 4051462


def test_allergy_kind_codes_are_preset_so_the_worker_warms_them():
    """No resource carries these codes, so a lookup warmed only from resources
    would resolve every allergy kind to concept 0 (found live on the dev server)."""
    from omop_sync.transform import ALLERGY_ANY_CODE, ALLERGY_CATEGORY_CODE, PRESET_CODES
    for code in (*ALLERGY_CATEGORY_CODE.values(), ALLERGY_ANY_CODE):
        assert (SNOMED, code) in PRESET_CODES
