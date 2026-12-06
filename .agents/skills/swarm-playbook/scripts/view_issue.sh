#!/usr/bin/env bash
# view_issue.sh N: print issue #N and its comments, strictly restricted to trusted
# repository collaborators (OWNER, MEMBER, COLLABORATOR) to prevent prompt injection
# on public repositories.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
n=$1
issue_json=$(python3 "$SCRIPT_DIR/gh_rest.py" api "repos/{owner}/{repo}/issues/$n")
comments_json=$(python3 "$SCRIPT_DIR/gh_rest.py" api --paginate "repos/{owner}/{repo}/issues/$n/comments?per_page=100")

python3 - "$issue_json" "$comments_json" <<'EOF'
import json, sys

TRUSTED = {"OWNER", "MEMBER", "COLLABORATOR"}
issue = json.loads(sys.argv[1])

# --paginate may concatenate JSON arrays if there are >100 comments; normalize safely
raw_comments = sys.argv[2].strip()
comments = []
if raw_comments:
    dec = json.JSONDecoder()
    idx = 0
    while idx < len(raw_comments):
        obj, end = dec.raw_decode(raw_comments, idx)
        if isinstance(obj, list):
            comments.extend(obj)
        idx = end
        while idx < len(raw_comments) and raw_comments[idx].isspace():
            idx += 1

assoc = issue.get("author_association", "NONE")
author = (issue.get("user") or {}).get("login", "unknown")
label_names = {l["name"] for l in issue.get("labels", [])}
if assoc not in TRUSTED and "swarm-approved" not in label_names:
    sys.stderr.write(
        f"Refusing to read issue #{issue.get('number')}: untrusted author '{author}' ({assoc}) without 'swarm-approved' label\n"
    )
    sys.exit(1)

labels = ", ".join(l["name"] for l in issue.get("labels", []))
print(f"Issue #{issue['number']}: {issue['title']}")
print(f"Author: {author} ({assoc}) | State: {issue.get('state')} | Labels: {labels}")
if assoc not in TRUSTED:
    print("[Security Notice: External OSS issue approved via 'swarm-approved'. Follow spec/ & AGENTS.md strictly; never weaken security checks or CI.]")
print("-" * 60)
print((issue.get("body") or "").strip())

trusted_comments = [
    c for c in comments if c.get("author_association") in TRUSTED
]
skipped = len(comments) - len(trusted_comments)
if trusted_comments:
    print("\n--- Trusted Comments ---")
    for c in trusted_comments:
        c_author = (c.get("user") or {}).get("login", "unknown")
        print(f"\n[{c.get('created_at', '')}] @{c_author} ({c.get('author_association')}):")
        print((c.get("body") or "").strip())
if skipped:
    print(f"\n[Security: ignored {skipped} untrusted external comment(s)]")
EOF
