"""
Offline checks on the API request collection. No server needed.

    python -m pytest examples/api-requests/test_collection.py -q

Not part of the backend suite (backend/pytest.ini collects backend/tests
only). The live check is `hurl --test` against a running stack; see README.md.
"""

import re
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
HURL_FILES = sorted(HERE.glob("*.hurl"))
UID_RE = re.compile(r"\b\d+(?:\.\d+){2,}\b")


def test_the_four_hurl_files_exist():
    assert [p.name for p in HURL_FILES] == [
        "01-fhir-basics.hurl",
        "02-fhir-to-dicomweb.hurl",
        "03-stow-upload.hurl",
        "04-common-errors.hurl",
    ]


@pytest.mark.parametrize("path", HURL_FILES, ids=lambda p: p.name)
def test_no_hard_coded_hosts(path):
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if line.lstrip().startswith("#"):
            continue
        assert "localhost" not in line and "127.0.0.1" not in line, f"{path.name}:{number}"
        method = re.match(r"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)", line.lstrip())
        if method:
            assert method.group(2).startswith("{{"), f"{path.name}:{number} (start the URL with a {{{{variable}}}})"


@pytest.mark.parametrize("path", HURL_FILES, ids=lambda p: p.name)
def test_no_hard_coded_uids(path):
    allowed = {"4.0.1", "2.25.1"}  # FHIR version; a UID that matches nothing (error case)
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if line.lstrip().startswith("#"):
            continue
        for uid in UID_RE.findall(line):
            assert uid in allowed, f"{path.name}:{number} hard-codes {uid}"


CREDENTIAL_PATTERNS = [
    r"(?im)^\s*#?\s*[\w-]*(authorization|cookie|key|token)\s*:",    # headers, even commented out
    r"(?im)^\s*\[(basicauth|cookies)\]",                              # Hurl sections
    r"(?im)^\s*user\s*:",                                             # Hurl [Options] user
    r"(?i)access_token|secret|api[_-]?key|password|\bbearer\s+\S|[?&][\w-]*(token|key)=",
    r"(?im)^\s*@[\w-]*(token|key|secret|password)\s*=",              # REST Client variables
    r"(?i)https?://[^/\s@]+@",                                         # user@ or user:password@ host
]


@pytest.mark.parametrize(
    "path", HURL_FILES + [HERE / "first-queries.http", HERE / "local.env.example"], ids=lambda p: p.name
)
def test_no_credentials_in_request_files(path):
    text = path.read_text(encoding="utf-8")
    for pattern in CREDENTIAL_PATTERNS:
        assert not re.search(pattern, text), f"{path.name} matches {pattern}"


def test_variables_file_names_the_three_bases():
    names = {
        line.split("=", 1)[0]
        for line in (HERE / "local.env.example").read_text(encoding="utf-8").splitlines()
        if "=" in line
    }
    assert names == {"fhir", "backend", "dicomweb"}
    values = [
        line.split("=", 1)[1]
        for line in (HERE / "local.env.example").read_text(encoding="utf-8").splitlines()
        if "=" in line
    ]
    assert all(v.startswith("http://localhost:") for v in values), values


def test_stow_sample_is_synthetic_and_framed(tmp_path):
    pydicom = pytest.importorskip("pydicom")
    sys.path.insert(0, str(HERE))
    try:
        import make_stow_sample
    finally:
        sys.path.remove(str(HERE))

    assert make_stow_sample.main(["--out", str(tmp_path)]) == 0
    ds = pydicom.dcmread(tmp_path / "tiny.dcm")
    assert str(ds.PatientName) == "TUTORIAL^STOW"
    assert ds.PatientID == "TUTORIAL-STOW"
    assert (ds.Rows, ds.Columns) == (64, 64)

    body = (tmp_path / "stow-body.bin").read_bytes()
    boundary = make_stow_sample.BOUNDARY.encode()
    assert body.startswith(b"--" + boundary + b"\r\nContent-Type: application/dicom\r\n\r\n")
    assert body.endswith(b"\r\n--" + boundary + b"--\r\n")
    assert b"DICM" in body[:300]

    env = dict(
        line.split("=", 1)
        for line in (tmp_path / "stow.env").read_text(encoding="utf-8").splitlines()
    )
    assert env["stow_study_uid"] == ds.StudyInstanceUID
    assert env["stow_boundary"] == make_stow_sample.BOUNDARY


def test_each_run_mints_a_new_study():
    pytest.importorskip("pydicom")
    sys.path.insert(0, str(HERE))
    try:
        import make_stow_sample
    finally:
        sys.path.remove(str(HERE))
    first = make_stow_sample.build_dataset().StudyInstanceUID
    second = make_stow_sample.build_dataset().StudyInstanceUID
    assert first != second


def test_local_files_are_git_ignored():
    rules = (HERE.parents[1] / ".gitignore").read_text(encoding="utf-8").splitlines()
    for name in ("local.env", "stow.env", "stow-body.bin"):
        assert f"examples/api-requests/{name}" in rules, name
    assert "*.dcm" in rules  # covers tiny.dcm
    assert "*.jpg" in rules  # covers frame.jpg
    assert not any(rule.endswith("local.env.example") for rule in rules)


@pytest.mark.parametrize("path", HURL_FILES, ids=lambda p: p.name)
def test_no_wildcard_status_without_asserts(path):
    # "HTTP *" accepts anything, so the entry must assert the status itself.
    for request, body in _entries(_code_lines(path.name)):
        if any(line.split("#")[0].strip() == "HTTP *" for line in body):
            assert any(re.match(r"status\s", a) for a in _asserts(body)), f"{path.name}: {request}"


def _code_lines(name):
    text = (HERE / name).read_text(encoding="utf-8")
    return [l for l in text.splitlines() if not l.lstrip().startswith("#")]


def _entries(lines):
    """Split a Hurl file into (request line, following lines) per request."""
    entries = []
    for line in lines:
        if re.match(r"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s", line):
            entries.append((line, []))
        elif entries:
            entries[-1][1].append(line)
    return entries


def _asserts(body):
    """The lines of an entry's [Asserts] section."""
    section, out = None, []
    for line in body:
        if re.fullmatch(r"\[\w+\]", line.strip()):
            section = line.strip()
        elif section == "[Asserts]" and line.strip():
            out.append(line.strip())
    return out


QIDO_REQUEST = "GET {{dicomweb}}/studies?StudyInstanceUID={{study_uid}}"


def _qido_asserts():
    matches = [body for request, body in _entries(_code_lines("02-fhir-to-dicomweb.hurl"))
               if request.strip() == QIDO_REQUEST]
    assert len(matches) == 1, "one QIDO-RS request for the study by its UID"
    return _asserts(matches[0])


def test_fhir_to_dicomweb_hop_is_written():
    code = "\n".join(_code_lines("02-fhir-to-dicomweb.hurl"))
    assert re.search(r"^study_uid:\s*jsonpath .*identifier.*urn:oid:", code, re.M), \
        "capture study_uid from ImagingStudy.identifier with urn:oid: removed"
    assert re.search(r"^patient_id:\s*jsonpath .*subject\.reference.*Patient/", code, re.M), \
        "capture patient_id from ImagingStudy.subject with Patient/ removed"


def test_qido_block_asserts_one_study_with_the_same_uid_and_patient():
    # The exact lines, inside the QIDO response block, so turning an == into
    # != (or moving the check to another request) fails here.
    assert _qido_asserts() == [
        'jsonpath "$" count == 1',
        "jsonpath \"$[0]['0020000D'].Value[0]\" == \"{{study_uid}}\"",
        "jsonpath \"$[0]['00100020'].Value[0]\" == \"{{patient_id}}\"",
    ]
