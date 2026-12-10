CREATE TABLE IF NOT EXISTS cdm.image_occurrence (
    image_occurrence_id integer NOT NULL PRIMARY KEY,
    person_id integer NOT NULL,
    procedure_occurrence_id integer NOT NULL,
    visit_occurrence_id integer,
    anatomic_site_concept_id integer,
    wadors_uri varchar(10000),
    local_path varchar(10000),
    image_occurrence_date date NOT NULL,
    image_study_uid varchar(10000) NOT NULL,
    image_series_uid varchar(10000) NOT NULL,
    modality_concept_id integer NOT NULL
);
CREATE INDEX IF NOT EXISTS image_occurrence_person ON cdm.image_occurrence (person_id);
CREATE INDEX IF NOT EXISTS image_occurrence_procedure ON cdm.image_occurrence (procedure_occurrence_id);
CREATE TABLE IF NOT EXISTS cdm.image_feature (
    image_feature_id integer NOT NULL PRIMARY KEY,
    person_id integer NOT NULL,
    image_occurrence_id integer NOT NULL,
    image_feature_event_field_concept_id integer,
    image_feature_event_id integer,
    image_feature_concept_id integer NOT NULL,
    image_feature_type_concept_id integer NOT NULL,
    image_finding_concept_id integer,
    image_finding_id integer,
    anatomic_site_concept_id integer,
    alg_system varchar(10000),
    alg_datetime timestamp
);
CREATE INDEX IF NOT EXISTS image_feature_occurrence ON cdm.image_feature (image_occurrence_id);
