# MI-CDM (medical imaging extension to the OMOP CDM)

Source: Park et al., "Development of Medical Imaging Data Standardization for
Imaging-Based Observational Research: OMOP Common Data Model Extension"
(J Imaging Inform Med, 2024; https://pubmed.ncbi.nlm.nih.gov/38315345/), and
its reference implementation, https://github.com/paulnagy/DICOM2OMOP
(Apache-2.0).

- `micdm.sql`: the two extension tables, column for column as that
  repository's `dicom_standard_to_omop/build_imaging_extension.ipynb` creates
  them. Added here: the target schema and a primary key on each table.
- `dicom_concepts.csv`: that repository's
  `files/OMOP CDM Staging/omop_table_staging_v5.csv`, unmodified. 8,811
  custom DICOM concepts (attributes and value-set codes) in the id range
  2,128,000,010 to 2,128,009,701. They are **not** standard concepts and not
  part of an Athena download. Loaded only when the vocabulary holds no
  `DICOM` concepts already.
