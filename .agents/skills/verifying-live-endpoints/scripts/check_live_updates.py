#!/usr/bin/env python3
"""Check that a RUNNING WintEHR stack pushes writes to every open session.

Opens several WebSocket sessions watching one patient (and two watching a
different patient), then creates, edits and deletes a test Condition
through the FHIR proxy and counts what each session heard. Passing means:

  * every session watching the patient heard each step exactly once,
  * the sessions watching the other patient heard nothing,
  * the delete named the patient and carried a {resourceType, id} stub.

Why this exists: the prod profile runs several uvicorn workers, each with
its own table of connected browsers. A single-worker dev stack passes this
check even when broadcasts never leave the worker that handled the write;
on a multi-worker stack that fault shows up as "only some sessions heard
it". Run it against a stack started with the prod profile to check that.

Standard library only. It WRITES: each round creates one Condition named
"Live-update self-test" and deletes it again; anything left behind is
listed at the end. Ask before pointing it at a shared server.

    python3 check_live_updates.py                       # http://localhost:8000
    python3 check_live_updates.py --base-url http://host --sessions 12 --rounds 5

Exit status: 0 pass, 1 fail, 2 when the stack could not be reached.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import socket
import ssl
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

FHIR_JSON = "application/fhir+json"
MARKER = "Live-update self-test"


def http(method: str, url: str, token: str | None = None, body: dict | None = None,
         timeout: float = 30.0) -> tuple[int | None, dict]:
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = FHIR_JSON if "/fhir/" in url else "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    except Exception as exc:  # refused, DNS, TLS, timeout
        return None, {"error": f"{type(exc).__name__}: {exc}"}
    try:
        return status, json.loads(raw) if raw else {}
    except ValueError:
        return status, {}


class Session:
    """One WebSocket session: a minimal RFC 6455 text-frame client."""

    def __init__(self, base: str, token: str | None, timeout: float):
        parts = urllib.parse.urlsplit(base)
        secure = parts.scheme == "https"
        host, port = parts.hostname, parts.port or (443 if secure else 80)
        path = "/api/ws" + (f"?token={urllib.parse.quote(token)}" if token else "")
        sock = socket.create_connection((host, port), timeout=timeout)
        if secure:
            context = ssl.create_default_context()
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            sock = context.wrap_socket(sock, server_hostname=host)
        key = base64.b64encode(os.urandom(16)).decode()
        sock.sendall((
            f"GET {path} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n").encode())
        self.sock, self.buf = sock, b""
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = sock.recv(4096)
            if not chunk:
                raise ConnectionError("socket closed during the WebSocket handshake")
            head += chunk
        head, _, self.buf = head.partition(b"\r\n\r\n")
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError(head.split(b"\r\n", 1)[0].decode("latin-1"))
        sock.settimeout(None)
        self.updates: list[dict] = []
        self.lock = threading.Lock()
        threading.Thread(target=self._read, daemon=True).start()

    def _frame(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        n = len(payload)
        head = bytes([0x80 | opcode])
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        with self.lock:
            self.sock.sendall(head + mask + body)

    def send(self, message: dict) -> None:
        self._frame(0x1, json.dumps(message).encode())

    def _take(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _read(self) -> None:
        text = b""
        try:
            while True:
                b0, b1 = self._take(2)
                n = b1 & 0x7F
                if n == 126:
                    n = struct.unpack(">H", self._take(2))[0]
                elif n == 127:
                    n = struct.unpack(">Q", self._take(8))[0]
                payload = self._take(n)
                opcode = b0 & 0x0F
                if opcode == 0x9:                      # protocol ping
                    self._frame(0xA, payload)
                elif opcode == 0x8:                    # close
                    return
                elif opcode in (0x0, 0x1):
                    text += payload
                    if b0 & 0x80:
                        self._on_text(text)
                        text = b""
        except Exception:
            return

    def _on_text(self, raw: bytes) -> None:
        try:
            message = json.loads(raw)
        except ValueError:
            return
        if message.get("type") == "ping":              # application-level keepalive
            self.send({"type": "pong"})
        elif message.get("type") == "update":
            self.updates.append(message.get("data") or {})

    def close(self) -> None:
        try:
            self._frame(0x8, b"")
            self.sock.close()
        except Exception:
            pass


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base-url",
                    default=os.getenv("WINTEHR_API_URL", "http://localhost:8000"),
                    help="backend base URL (env WINTEHR_API_URL; default %(default)s)")
    ap.add_argument("--user", default="demo", help="training login (default demo)")
    ap.add_argument("--password", default="password")
    ap.add_argument("--sessions", type=int, default=12,
                    help="sessions to open; use at least three per backend worker "
                         "so every worker is likely to hold one (default %(default)s)")
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--settle", type=float, default=1.5,
                    help="seconds to wait for messages after each round")
    ap.add_argument("--timeout", type=float, default=30.0)
    ap.add_argument("--hapi-url", default=None,
                    help="write the test Conditions straight to this HAPI base "
                         "(e.g. http://localhost:8888/fhir) instead of through the "
                         "backend, to prove the HAPI Subscription bridge delivers "
                         "writes that bypass the backend")
    args = ap.parse_args()
    if args.sessions < 3:
        ap.error("--sessions must be at least 3")

    base = args.base_url.rstrip("/")
    print(f"Checking live updates on {base}")
    status, _ = http("GET", f"{base}/api/health", timeout=args.timeout)
    if status is None:
        print("  cannot reach the backend. Nothing was verified; say so.")
        return 2

    status, payload = http("POST", f"{base}/api/auth/login",
                           body={"username": args.user, "password": args.password},
                           timeout=args.timeout)
    token = next((payload.get(k) for k in ("access_token", "session_token", "token")
                  if payload.get(k)), None)
    if status != 200:
        print(f"  login as {args.user!r} failed ({status}); continuing without a token")

    status, bundle = http("GET", f"{base}/fhir/R4/Patient?_count=2&_elements=id",
                          token, timeout=args.timeout)
    ids = [e["resource"]["id"] for e in bundle.get("entry", [])]
    if len(ids) < 2:
        print(f"  need two patients to test with; the Patient search returned {len(ids)} "
              f"(http {status})")
        return 2
    patient, other = ids

    # Where the test writes go: the backend's FHIR proxy (announces its own
    # writes) or HAPI itself (only the Subscription bridge can announce those).
    write_base = f"{args.hapi_url.rstrip('/')}" if args.hapi_url else f"{base}/fhir/R4"
    write_token = None if args.hapi_url else token
    if args.hapi_url:
        print(f"  writing straight to HAPI at {write_base} (bypassing the backend)")

    watchers = args.sessions - 2
    sessions: list[Session] = []
    created: list[str] = []
    ok = True
    try:
        for i in range(args.sessions):
            s = Session(base, token, args.timeout)
            s.send({"type": "subscribe", "data": {
                "subscription_id": f"live-check-{i}",
                "patient_ids": [patient if i < watchers else other],
                "resource_types": ["Condition"]}})
            sessions.append(s)
        print(f"  {watchers} sessions watching Patient/{patient}, 2 watching Patient/{other}")
        time.sleep(args.settle)

        for r in range(args.rounds):
            body = {
                "resourceType": "Condition",
                "subject": {"reference": f"Patient/{patient}"},
                "clinicalStatus": {"coding": [{
                    "system": "http://terminology.hl7.org/CodeSystem/condition-clinical",
                    "code": "active"}]},
                "code": {"text": f"{MARKER} {r + 1}"},
            }
            status, made = http("POST", f"{write_base}/Condition", write_token, body, args.timeout)
            cid = made.get("id")
            if not cid:
                print(f"  round {r + 1}: create failed (http {status})")
                ok = False
                break
            created.append(cid)
            # Straight to HAPI, each step is announced only after HAPI delivers
            # it and the bridge re-reads the resource, so give each step time to
            # land before the next changes what a re-read would find.
            step_pause = 2 * args.settle if args.hapi_url else 0  # HAPI delivers up to ~4s late
            time.sleep(step_pause)
            made["code"]["text"] += " (edited)"
            http("PUT", f"{write_base}/Condition/{cid}", write_token, made, args.timeout)
            time.sleep(step_pause)
            deleted, _ = http("DELETE", f"{write_base}/Condition/{cid}", write_token,
                              timeout=args.timeout)
            if deleted in (200, 204):
                created.remove(cid)
            time.sleep(args.settle)

            parts = []
            for action in ("created", "updated", "deleted"):
                counts = [sum(1 for m in s.updates
                              if m.get("resource_id") == cid and m.get("action") == action)
                          for s in sessions]
                once = counts[:watchers].count(1)
                dupes = sum(1 for c in counts[:watchers] if c > 1)
                leaked = sum(counts[watchers:])
                ok &= once == watchers and leaked == 0
                parts.append(f"{action} {once}/{watchers} once"
                             + (f", {dupes} duplicated" if dupes else "")
                             + (f", {leaked} leaked to the other patient" if leaked else ""))
            stub = next((m for m in sessions[0].updates
                         if m.get("resource_id") == cid and m.get("action") == "deleted"), None)
            if stub is not None:
                stub_ok = (stub.get("patient_id") == patient and
                           stub.get("resource") == {"resourceType": "Condition", "id": cid})
                ok &= stub_ok
                if not stub_ok:
                    parts.append("delete message lacks the patient or the stub")
            print(f"  round {r + 1}: " + " | ".join(parts))
    except Exception as exc:
        print(f"  stopped: {type(exc).__name__}: {exc}")
        ok = False
    finally:
        for cid in created:  # a round that died half way
            http("DELETE", f"{write_base}/Condition/{cid}", write_token, timeout=args.timeout)
        for s in sessions:
            s.close()

    query = urllib.parse.urlencode({"patient": patient, "code:text": MARKER,
                                    "_summary": "count"})
    _, left = http("GET", f"{base}/fhir/R4/Condition?{query}", token, timeout=args.timeout)
    print(f"  test conditions left behind: {left.get('total', 'unknown')}")
    if not ok:
        print("  A count below the number of watching sessions on a multi-worker stack "
              "means broadcasts are not crossing workers: check the backend log for "
              "'WebSocket relay' lines and that REDIS_URL reaches the container.")
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
