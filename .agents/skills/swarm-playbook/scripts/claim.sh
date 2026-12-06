#!/usr/bin/env bash
# claim.sh N NAME: claim issue N for worker NAME with a claimed:NAME label.
# Refuses to claim issues not authored by OWNER/MEMBER/COLLABORATOR unless explicitly
# labeled 'swarm-approved' by a repository collaborator.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
n=$1 name=$2
allowed=$(python3 "$SCRIPT_DIR/gh_rest.py" api "repos/{owner}/{repo}/issues/$n" | python3 -c '
import json, sys
i = json.load(sys.stdin)
assoc = i.get("author_association", "NONE")
labels = {l["name"] for l in i.get("labels", [])}
ok = assoc in {"OWNER", "MEMBER", "COLLABORATOR"} or "swarm-approved" in labels
print("yes" if ok else f"no:{assoc}")')
if [[ "$allowed" != "yes" ]]; then
  echo "Refusing to claim #$n: untrusted external issue ($allowed; needs collaborator author or swarm-approved label)" >&2
  exit 1
fi
python3 "$SCRIPT_DIR/gh_rest.py" label create "claimed:$name" --color BFD4F2 --force >/dev/null
python3 "$SCRIPT_DIR/gh_rest.py" issue edit "$n" --add-label "claimed:$name" >/dev/null
sleep 2
first=$(python3 "$SCRIPT_DIR/gh_rest.py" issue view "$n" --json labels | python3 -c '
import json, sys
names = sorted(l["name"][8:] for l in json.load(sys.stdin)["labels"] if l["name"].startswith("claimed:"))
print(names[0] if names else "")')
if [[ $first == "$name" ]]; then
  echo "claimed #$n as $name"
else
  python3 "$SCRIPT_DIR/gh_rest.py" issue edit "$n" --remove-label "claimed:$name" >/dev/null
  echo "#$n is held by $first; pick another issue" >&2
  exit 1
fi
