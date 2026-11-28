---
name: updating-a-running-server
description: Updates an already-deployed WintEHR server to newer code by rebuilding only the application images, leaving patient data, HAPI, the image archive and nginx untouched. Use when asked to deploy, redeploy, roll out, ship or push a merged change or a branch to a running server, to update or upgrade a deployment, to put a build on a dev, demo or shared box, or to restart the app after a change, and before running any deploy or compose command against a server that already holds data.
---

# Updating a running server

`./deploy.sh` builds a server from nothing: it generates patients, loads them
into HAPI and renders the nginx config. Run against a server that is already
up, it does that work again. Its `clean` command and `--clean-first` flag
delete every volume. An update of a running server must therefore never go
through `deploy.sh`; it rebuilds the application images and recreates only
those containers.

The mechanics live in `control-plane/update.sh`. This skill is the decisions
around it.

## 1. Confirm the target and the authority

- **Which server.** The host is never written in this repo (root `CLAUDE.md`
  rule 4). Get it from the user. Do not guess one from shell history or notes.
- **Permission.** Updating a server other people use is the user's call each
  time; a go-ahead for one change does not cover the next one.
- **What is running there now.** On the host, in the repo checkout:

  ```bash
  git status --short --branch && git log --oneline -1
  docker compose --profile prod ps --format '{{.Name}}\t{{.Status}}'
  ```

  Stop and report if the checkout has local commits or modified tracked
  files that you did not expect. A server is sometimes left on a feature
  branch or a local merge on purpose, and a fast-forward would either fail
  or silently replace it.

## 2. Decide which images the change needs

List the files that changed between the server's commit and the target.

| Changed | Rebuild |
|---|---|
| `backend/` | `backend-prod` |
| `frontend/` | `frontend-prod` (frontend settings are baked in at build time, so a changed `REACT_APP_*` value also needs this) |
| `control-plane/` | `control-plane` |
| only docs, tests, skills, CI | nothing; pull and stop |

Anything else is **not an image update** and needs its own plan agreed with
the user before you touch the server:

- `docker-compose.yml`: a new variable or volume on an app service is safe
  with the steps below; a change to `postgres`, `hapi-fhir`, `redis`, `nginx`
  or the `dicom` services means recreating a container that holds data or
  routing.
- `deploy/nginx-prod.conf.template`: the server runs a rendered copy that
  `deploy.sh` wrote and that may carry host-specific edits. Compare before
  re-rendering.
- `deploy/hapi-overlay/` or `postgres-init/`: HAPI rebuild or schema work.
  `postgres-init/` scripts do not run again on an existing database.
- A new variable in `.env.example`: add it to the server's `.env` first. Never
  print the contents of `.env`; it holds the server's secrets.

## 3. Apply

Preferred, when the Command Center is reachable and the target is the tip of
the branch the server tracks: Control tab, Updates, Preview, then Apply. It
shows the commits and what blocks a fast-forward, runs
`control-plane/update.sh` in a helper container, and writes an audit event.
`docs/COMMAND_CENTER.md` (slice 14) describes it.

Otherwise run the same four steps by hand on the host, in the repo checkout.
Read `control-plane/update.sh` for the exact commands: fetch, fast-forward
only, `docker compose build` of the chosen services, then `up -d --no-deps`
of those same services. Three details matter:

- **Name the services.** A bare `docker compose up -d` recreates everything
  whose definition changed, including the database.
- **Keep `--no-deps`.** Without it compose may also recreate the services the
  app depends on.
- **Fast-forward only.** If it refuses, the server has diverged; go back to
  step 1 and ask.

For a branch that is not merged yet, check that branch out on the host
instead of fast-forwarding, and tell the user the server is now off the main
branch so the next update is not a surprise.

Run long commands so that a dropped connection does not kill the build (send
the script over `ssh host 'bash -s'`, or use `nohup`), and wait on a condition
rather than a fixed delay.

Never run on a server that holds data: `./deploy.sh` in any form,
`docker compose down`, anything with `-v` or `--volumes`,
`docker volume rm`, `docker system prune --volumes`, or the Synthea pipeline.

## 4. Check that it came up

A recreated container that is running is not yet a working server.

1. `git log --oneline -1` on the host shows the target commit.
2. The health endpoint answers 200 **from outside**, at the URL a browser
   uses, and lists nothing under `routers.failed`. The first seconds after a
   recreate can answer 502 while the workers start; retry until it settles.
3. The backend log has one `WebSocket relay: started` line per worker. Fewer
   lines, or a line saying broadcasts stay in-process, means Redis is not
   reachable from the backend and live updates will reach only some sessions.
4. Load the frontend in a browser with a hard reload and confirm the change
   is there; a stale bundle looks exactly like a failed deploy.
5. Run the `verifying-live-endpoints` skill against the server for the thing
   that changed. Its write checks create test data, which is again the
   user's call on a shared server.

If it did not come up: the previous commit is in `git reflog` on the host.
Check it out, rebuild the same services, and report what failed with the log
lines. Do not try other fixes on the server.

## 5. Report

State the server, the commit before and after, which images were rebuilt,
what you checked afterwards and what you saw, and anything on the server that
was left as it was on purpose (a skipped compose or nginx change, for
example).
