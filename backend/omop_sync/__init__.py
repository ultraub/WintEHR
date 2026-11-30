"""FHIR -> OMOP CDM sync worker (optional module `omop-sync`).

A separate process, not part of the API: it reads FHIR from HAPI on a
schedule and writes an OMOP CDM v5.4 database. One way only; nothing is
written back to HAPI. See docs/modules/OMOP_SYNC.md.
"""
