# API request collection

Runnable requests for [the first FHIR and DICOMweb queries tutorial](../../docs/FIRST_QUERIES_TUTORIAL.md).
Each step of the tutorial has its requests here.

| File | What it covers |
|---|---|
| `01-fhir-basics.hurl` | Steps 0 to 7: health check, capability statement, search, read, `$everything`, Observations, DiagnosticReport |
| `02-fhir-to-dicomweb.hurl` | Steps 8 to 13: from a FHIR `ImagingStudy` to the same study in DICOMweb (QIDO-RS, WADO-RS) and back |
| `03-stow-upload.hurl` | Step 14: upload one synthetic DICOM file with STOW-RS |
| `04-common-errors.hurl` | Step 15: requests that fail on purpose |
| `first-queries.http` | The main steps for the VS Code REST Client extension, click to run |
| `make_stow_sample.py` | Writes the synthetic file and STOW body that step 14 sends |
| `local.env.example` | The three base URLs |
| `test_collection.py` | Offline checks on this folder (no server needed) |

## Install Hurl

[Hurl](https://hurl.dev) is one binary, Apache-2.0, no account. Use version 6.1
or later (the asserts use `contains` on lists).

| OS | Command |
|---|---|
| Windows | `winget install hurl` (needs the Visual C++ Redistributable) |
| macOS | `brew install hurl` |
| Linux | the `.deb` or binary from the [releases page](https://github.com/Orange-OpenSource/hurl/releases) |

## Run it

```bash
cd examples/api-requests
cp local.env.example local.env          # edit if your ports differ
hurl --test --variables-file local.env 01-fhir-basics.hurl 02-fhir-to-dicomweb.hurl 04-common-errors.hurl

pip install "pydicom>=3"                # once (in a venv if pip refuses)
python make_stow_sample.py              # writes tiny.dcm, stow-body.bin, stow.env
hurl --test --variables-file local.env --variables-file stow.env 03-stow-upload.hurl
```

`hurl --test` doubles as a "does my install work" check. Add
`--very-verbose` to see every request and response.

| Variable | Default | What it is |
|---|---|---|
| `fhir` | `http://localhost:8888/fhir` | HAPI FHIR, published by the dev profile |
| `backend` | `http://localhost:8000` | The WintEHR backend |
| `dicomweb` | `http://localhost:8080/dcm4chee-arc/aets/DCM4CHEE/rs` | dcm4chee DICOMweb, `dicom` profile, loopback only |

`dicomweb` answers only on the machine that runs Docker. From another
machine, use an SSH tunnel to port 8080.

## Rules for this folder

- Synthetic data only. Never point these requests at a server that holds
  real patient data.
- No hosts, ids or UIDs in the `.hurl` files. Hosts come from the variables
  file; ids and UIDs are captured from responses, so the collection works on
  any fresh deploy. `test_collection.py` checks the hosts and UIDs:

  ```bash
  python -m pytest examples/api-requests/test_collection.py -q   # from the repo root
  ```

- No credentials in any request file. The default training stack needs no
  token for these requests. `test_collection.py` looks for the common forms.
- `local.env`, `stow.env`, `tiny.dcm`, `stow-body.bin` and `frame.jpg` are
  local files. The repo's `.gitignore` keeps them out of git (`git status`
  stays clean after a run).
