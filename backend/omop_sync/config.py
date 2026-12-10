"""Worker configuration, all from the environment (root CLAUDE.md rule 4)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from urllib.parse import quote


def _default_database_url() -> str:
    user = os.getenv("POSTGRES_USER", "emr_user")
    password = os.getenv("POSTGRES_PASSWORD", "emr_password")
    host = os.getenv("OMOP_POSTGRES_HOST", "postgres")
    return f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}@{host}:5432/omop"


@dataclass(frozen=True)
class Config:
    database_url: str
    hapi_url: str
    vocab_dir: str
    interval_seconds: int
    reconcile_hour_utc: int
    page_size: int
    hapi_timeout: float
    wado_base_url: str
    reader_password: str
    # Databases the read-only role must not reach (the EHR's own, by default)
    guard_databases: tuple

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            database_url=os.getenv("OMOP_DATABASE_URL") or _default_database_url(),
            hapi_url=os.getenv("HAPI_FHIR_URL", "http://localhost:8888/fhir").rstrip("/"),
            vocab_dir=os.getenv("OMOP_VOCAB_DIR", "/vocab"),
            interval_seconds=int(os.getenv("OMOP_SYNC_INTERVAL_SECONDS", "3600")),
            reconcile_hour_utc=int(os.getenv("OMOP_RECONCILE_HOUR_UTC", "7")),
            page_size=int(os.getenv("OMOP_SYNC_PAGE_SIZE", "500")),
            hapi_timeout=float(os.getenv("OMOP_HAPI_TIMEOUT", "120")),
            wado_base_url=os.getenv("OMOP_WADO_BASE_URL", "").rstrip("/"),
            reader_password=os.getenv("OMOP_READER_PASSWORD", ""),
            guard_databases=(os.getenv("POSTGRES_DB", "emr_db"),),
        )
