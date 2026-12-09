# deploy/ — deployment configuration

Configuration loading, SSL setup, Azure networking, and the HAPI FHIR Docker
overlay. **Inherits** root `CLAUDE.md`.

The deployment *entry points* — `deploy.sh` and `docker-compose.yml` — live at the
repo root. This directory holds the supporting config tooling they call.

---

> `./deploy.sh` builds a server from nothing. To put newer code on a server
> that is already running, use the `updating-a-running-server` skill instead.

## How deployment works

`./deploy.sh` drives everything via a single root `docker-compose.yml` with
`dev` / `prod` profiles plus a `dicom` profile (dcm4chee VNA) that the script
adds unless `--skip-dicom` is passed:

```bash
./deploy.sh                      # dev profile (default)
./deploy.sh --environment prod --domain host.example.com   # prod (-e also works)
./deploy.sh --skip-build         # reuse existing images
./deploy.sh --skip-dicom         # no VNA stack
./deploy.sh status | stop | clean | logs [service]
```

Prod with `--domain` rewrites `DOMAIN`/`ENVIRONMENT`/`REACT_APP_*` in `.env`
and renders `nginx-prod.conf.template` → `rendered/nginx.conf` (gitignored),
then runs `init-ssl.sh` after the stack is up.

Profile is also read from a root `config.yaml` (`environment:` key) if present.
Patient data volume comes from the `PATIENT_COUNT` env var (default 20; forced to
100 for prod) — `deploy.sh` runs `backend/scripts/synthea_to_hapi_pipeline.py`
positionally as `<count> <state>`.

Services started: `hapi-fhir`, `postgres`, `redis`, `backend-dev|prod`,
`frontend-dev|prod`, `control-plane` (both profiles), `nginx` + `certbot` (prod), `ldap`/`db`/`arc` (dicom,
host ports bound to `127.0.0.1`). Dev services publish on
`${DEV_BIND_ADDR:-127.0.0.1}` (pinned by `backend/tests/deploy/test_compose_dev_ports.py`,
which reads the compose file and cross-checks `docker compose config` when Docker is installed). All FHIR resources land in HAPI's `hfj_*`
tables; custom Postgres schemas come from `postgres-init/*.sql` on first boot.

---

## Files here

| File | Role |
|---|---|
| `hapi-overlay/` | Docker build context for HAPI FHIR — a custom overlay on the base `hapiproject/hapi` image (adds the CR cache-flush admin controller; see `backend/api/cds_hooks/CLAUDE.md`). Referenced by `docker-compose.yml` `build.context`. |
| `config_loader.py` | Loads / resolves deployment config |
| `validate_config.py` | Pre-deploy gate run by `deploy.sh`: `config.yaml` shape + the secret checks below. Exit 1 aborts a **prod** deploy (`--skip-validation` to override); dev only warns |
| `secrets_policy.py` | The secret/security-switch checks (no third-party imports; tested in `backend/tests/deploy/`). Example values (`emr_password`, example JWT keys) are errors in prod; `JWT_SECRET_KEY` or `JWT_SECRET` both accepted |
| `export_config.py` | Exports resolved config |
| `load_config.sh` | Shell entry to config loading |
| `nginx-prod.conf.template` | Tracked nginx config with `${DOMAIN}` placeholders; `rendered/` holds the output and is gitignored. Upstreams are `set $backend` / `set $frontend` variables plus `resolver 127.0.0.11`, never `upstream {}` blocks: nginx then re-resolves the service names and survives `up -d` recreating containers without a reload (`backend/tests/deploy/test_nginx_template.py` pins this) |
| `init-ssl.sh` | Placeholder cert → Let's Encrypt cert → renewal (there is no `setup-ssl.sh`) |
| `../control-plane/` | Control-plane sidecar image (`app.py`, own `Dockerfile`): the only container with `/var/run/docker.sock`, plus the repo mounted read-only at `/repo`. Token-gated (`CONTROL_PLANE_TOKEN`), allow-listed containers (`CONTROL_PLANE_CONTAINERS` / `_RESTARTABLE`), never published. Also read-only `/host` (disk on the repo mount, meminfo, loadavg; `?df=1` adds docker df) and `/certificates` (`openssl x509` over `certbot/conf/live/*/fullchain.pem`, never keys). Update-apply (`/update/*`) runs `update.sh` in a helper container from the same image (host repo bind-mounted rw at the host path, socket, repo owner's uid; `CONTROL_PLANE_COMPOSE_PROFILE` / `CONTROL_PLANE_UPDATE_SERVICES` say what it rebuilds); the image carries the static Docker CLI + compose plugin for that and nothing else. Backend proxies it; tests in `backend/tests/control_plane/`. |
| `configure-azure-nsg.sh` | Azure NSG rules 22/80/443; honours `WINTEHR_SECURITY_ALLOWED_IPS` |

---

## Key environment variables

Beyond the root-level vars, deployment uses:

```
PATIENT_COUNT=20                 # synthetic patients to load
JWT_SECRET_KEY=                  # canonical; JWT_SECRET accepted as fallback
HAPI_ADMIN_TOKEN=                # bearer token for HAPI overlay admin endpoints
WINTEHR_SSL_DOMAIN_NAME=         # set to localhost to skip Let's Encrypt
```

The backend gets only what the compose `environment:` list names (no
`env_file:`). `CORS_ORIGINS`, `EXTERNAL_SERVICES_URL_ALLOWLIST`,
`SMART_ENABLED` and `SMART_ALLOW_UNPROTECTED` are forwarded with defaults
that mirror the backend's; the SMART ones must never be forwarded as empty
strings (the backend reads "" as false). New backend settings go in both
`backend-dev` and `backend-prod`. See `docs/SECURITY.md`.

All external URLs must stay env-driven — see root rule 4. Do not hardcode a
deployment host anywhere in this directory or in compose files.

---

## Debugging — symptom → where to look

| Symptom | Look at |
|---|---|
| A service won't come up | `docker-compose ps`; `docker-compose logs <service>` |
| HAPI image changes not taking effect | rebuild — `hapi-overlay/` is a build context, not a pulled image; `./deploy.sh` without `--skip-build` |
| Wrong profile deployed | root `config.yaml` `environment:` key overrides the default |
| Prod deploy exits at "Validating configuration" | `.env` still has example secrets — fix them; `secrets_policy.py` lists the blocked values |
| CDS cache-flush admin calls failing | `HAPI_ADMIN_TOKEN` unset, or the `hapi-overlay/` controller not built in |
| Patient data missing after deploy | `PATIENT_COUNT`; the `synthea_to_hapi_pipeline.py` step in `deploy.sh` logs |
| SSL / cert errors in prod | `init-ssl.sh`; nginx logs; port 80 must be open to Any for HTTP-01 |
| nginx can't start after upgrade | Container still mounts the deleted `nginx-prod.conf` — recreate `emr-nginx` |

---

## Out of scope here

- `deploy.sh` and `docker-compose.yml` themselves — repo root.
- Custom schema DDL — `postgres-init/*.sql`.
- Configuration *reference* (what each setting means) — `docs/CONFIGURATION.md`,
  `docs/DEPLOYMENT.md`.
