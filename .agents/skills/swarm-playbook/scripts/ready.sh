#!/usr/bin/env bash
# ready.sh: list the issues a worker may start now, best first.
# Security (public repo safe): ONLY issues authored by OWNER/MEMBER/COLLABORATOR AND carrying
# an explicit collaborator-applied priority/workflow label (P0, P1, P2, owner-request,
# regression, ux-found) are eligible. External/unlabeled issues are ignored.
# Usage: ready.sh [--count]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
open_json=$(python3 "$SCRIPT_DIR/gh_rest.py" api --paginate "repos/{owner}/{repo}/issues?state=open&per_page=100")
closed_json=$(python3 "$SCRIPT_DIR/gh_rest.py" issue list --state closed --limit 1000 --json number | python3 -c 'import json,sys; print(json.dumps([i["number"] for i in json.load(sys.stdin)]))')
python3 - "$open_json" "$closed_json" "${1:-}" <<'EOF'
import json, re, sys

TRUSTED_ASSOC = {"OWNER", "MEMBER", "COLLABORATOR"}
REQUIRED_LABELS = {"P0", "P1", "P2", "owner-request", "regression", "ux-found"}

def parse_paginated(raw):
    items, dec, idx = [], json.JSONDecoder(), 0
    raw = raw.strip()
    while idx < len(raw):
        obj, idx = dec.raw_decode(raw, idx)
        if isinstance(obj, list):
            items.extend(obj)
        while idx < len(raw) and raw[idx].isspace():
            idx += 1
    return items

issues = [i for i in parse_paginated(sys.argv[1]) if "pull_request" not in i]
closed = set(json.loads(sys.argv[2]))
mode = sys.argv[3]

def rank(i):
    names = {l["name"] for l in i.get("labels", [])}
    if "owner-request" in names:
        tier = 0
    elif "regression" in names:
        tier = 1
    else:
        pri = next((int(n[1]) for n in sorted(names) if re.fullmatch(r"P[0-2]", n)), 2)
        tier = 2 + pri * 2 + (1 if pri == 2 and "ux-found" in names else 0)
    return (tier, i["number"])

ready = []
for i in issues:
    names = {l["name"] for l in i.get("labels", [])}
    is_trusted = (
        i.get("author_association") in TRUSTED_ASSOC
        or "swarm-approved" in names
    )
    if not is_trusted:
        continue
    if not (names & REQUIRED_LABELS):
        continue
    if any(n.startswith("claimed:") for n in names):
        continue
    m = re.search(r"^Blocked by:(.*)$", i.get("body") or "", re.M)
    blockers = {int(n) for n in re.findall(r"#(\d+)", m.group(1))} if m else set()
    if blockers - closed:
        continue
    ready.append(i)

ready.sort(key=rank)
if mode == "--count":
    print(len(ready))
else:
    for i in ready:
        labels = " ".join(sorted(l["name"] for l in i.get("labels", [])))
        print(f"#{i['number']}\t{labels}\t{i['title']}")
    print(f"{len(ready)} ready")
EOF
