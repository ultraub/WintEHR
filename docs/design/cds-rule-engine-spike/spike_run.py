"""Phase 0 spike: deploy hand-compiled CQL twins of the five seeds, run both
paths over a patient sample, compare cards and time the calls."""
import json, sys, time, urllib.request, urllib.error, statistics, pathlib

H = "http://localhost"
HOOK_INSTANCE = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
PAIRS = [  # (visual seed id, spike id, cql file, hook)
    ("diabetes-screening-reminder", "zz-spike-diabetes-screening", "diabetes-screening.cql", "patient-view"),
    ("a1c-poor-control", "zz-spike-a1c-poor-control", "a1c-poor-control.cql", "patient-view"),
    ("hypertension-followup", "zz-spike-hypertension-followup", "hypertension-followup.cql", "patient-view"),
    ("ckd-nephrology-referral", "zz-spike-ckd-referral", "ckd-nephrology-referral.cql", "patient-view"),
    ("elderly-medication-safety", "zz-spike-elderly-meds", "elderly-medication-safety.cql", "medication-prescribe"),
]

def call(method, path, body=None, timeout=120):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(H + path, data=data, method=method, headers={"Content-Type": "application/json"})
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.load(r), (time.perf_counter() - t0) * 1000
    except urllib.error.HTTPError as e:
        try: payload = json.load(e)
        except Exception: payload = {"detail": e.read().decode()[:200]}
        return e.code, payload, (time.perf_counter() - t0) * 1000

def ensure_deployed():
    for _, sid, cql_file, hook in PAIRS:
        st, body, _ = call("GET", f"/api/cds-visual-builder/services/{sid}")
        if st == 200 and body.get("status") == "ACTIVE":
            continue
        cql = pathlib.Path(cql_file).read_text()
        if st != 200:
            st, body, _ = call("POST", "/api/cds-visual-builder/services", {
                "service_id": sid, "name": sid, "description": "phase-0 spike twin", "service_type": "cql-based",
                "hook_type": hook, "conditions": [], "cql_source": cql,
                "card_config": {"summary": "spike", "indicator": "info", "detail": "spike", "source": {"label": "spike"}},
                "display_config": {"presentationMode": "popup"}, "created_by": "spike"})
            assert st == 201, (sid, st, body)
        st, body, _ = call("POST", f"/api/cds-visual-builder/services/{sid}/deploy", {"notes": "spike"})
        assert st == 200, (sid, st, body)
        print("deployed", sid)

def patients():
    st, b, _ = call("GET", "/fhir/R4/Patient?_count=20&_elements=id&_sort=birthdate")  # oldest first → meds/conditions
    ids = [e["resource"]["id"] for e in b.get("entry", [])]
    for code in ("433144002", "59621000"):
        st, b, _ = call("GET", f"/fhir/R4/Condition?code={code}&clinical-status=active&_count=2&_elements=subject")
        ids += [e["resource"]["subject"]["reference"].split("/")[1] for e in b.get("entry", [])]
    seen, out = set(), []
    for i in ids:
        if i not in seen: seen.add(i); out.append(i)
    return out

def fire(sid, hook, pid):
    ctx = {"userId": "Practitioner/demo-physician", "patientId": pid}
    if hook == "medication-prescribe":
        ctx["medications"] = {"resourceType": "Bundle", "type": "collection", "entry": []}
    st, body, ms = call("POST", f"/api/cds-services/{sid}", {"hook": hook, "hookInstance": HOOK_INSTANCE, "context": ctx})
    cards = body.get("cards") if st == 200 else None
    return st, (None if cards is None else [c["summary"] for c in cards]), ms

if __name__ == "__main__":
    ensure_deployed()
    pts = patients()
    print(f"{len(pts)} patients")
    lat = {"visual": [], "cql": []}
    rows, disagreements, errors = [], [], []
    for vid, sid, _, hook in PAIRS:
        for pid in pts:
            vs, vcards, vms = fire(vid, hook, pid)
            cs, ccards, cms = fire(sid, hook, pid)
            if vs == 200: lat["visual"].append(vms)
            if cs == 200: lat["cql"].append(cms)
            v_fired = bool(vcards) if vcards is not None else None
            c_fired = bool(ccards) if ccards is not None else None
            if vs != 200 or cs != 200:
                errors.append((vid, pid[:8], vs, cs, ccards))
            elif v_fired != c_fired:
                disagreements.append((vid, pid[:8], vcards, ccards))
            rows.append((vid, pid[:8], v_fired, c_fired, round(vms), round(cms)))
    fired = {}
    for vid, pid, vf, cf, _, _ in rows:
        d = fired.setdefault(vid, [0, 0, 0]); d[0] += 1; d[1] += bool(vf); d[2] += bool(cf)
    print("\nservice: patients / visual fired / cql fired")
    for k, (n, v, c) in fired.items(): print(f"  {k}: {n} / {v} / {c}")
    print("\ndisagreements:", len(disagreements))
    for d in disagreements[:12]: print("  ", d)
    print("errors:", len(errors))
    for e in errors[:8]: print("  ", e)
    for k, v in lat.items():
        if v: print(f"\n{k}: n={len(v)} median={statistics.median(v):.0f}ms p90={sorted(v)[int(len(v)*0.9)-1]:.0f}ms max={max(v):.0f}ms")
    # second pass on one service to see warm latency
    warm = [fire(PAIRS[3][1], "patient-view", pid)[2] for pid in pts[:10]]
    print(f"cql warm (ckd, 10 calls): median={statistics.median(warm):.0f}ms max={max(warm):.0f}ms")
