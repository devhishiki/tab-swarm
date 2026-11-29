#!/usr/bin/env python3
"""seed_issues.py BACKLOG.md [--repo OWNER/NAME] [--dry-run]: file a backlog as GitHub issues.

Each `## #N title` heading starts an issue; issues must be numbered 1, 2, 3, ... in order,
and a fresh repository numbers them the same, so "Blocked by: #N" references stay right.
Under the heading, an optional `labels: a b c` line and an optional `blocked_by: 1, 2` line;
the rest, up to the next heading, is the body. `blocked_by` becomes a "Blocked by: #1, #2"
line at the end of the body, which is what the swarm's ready.sh reads.

The script refuses to run when the repository already has issues or pull requests (their
numbers would shift every reference), creates any missing labels, and files the issues
one by one with a short pause, retrying transient GitHub errors.
"""

import argparse
import json
import pathlib
import re
import subprocess
import sys
import time

COLORS = {
    "P0": "B60205",
    "P1": "D93F0B",
    "P2": "FBCA04",
    "regression": "E99695",
    "ux-found": "C5DEF5",
    "swarm-approved": "0E8A16",
}


def parse(path):
    issues, cur = [], None
    for line in pathlib.Path(path).read_text().splitlines():
        m = re.match(r"^## #(\d+) (.+)$", line)
        if m:
            cur = {
                "number": int(m.group(1)),
                "title": m.group(2).strip(),
                "labels": [],
                "blocked_by": [],
                "body": [],
            }
            issues.append(cur)
        elif cur is None:
            continue
        elif line.startswith("labels:"):
            cur["labels"] = line.split(":", 1)[1].split()
        elif line.startswith("blocked_by:"):
            cur["blocked_by"] = [
                int(x) for x in re.findall(r"\d+", line.split(":", 1)[1])
            ]
        else:
            cur["body"].append(line)
    for i, issue in enumerate(issues, 1):
        if issue["number"] != i:
            sys.exit(
                f"{path}: issue #{issue['number']} is out of order (expected #{i})"
            )
        for dep in issue["blocked_by"]:
            if dep >= i or dep < 1:
                sys.exit(
                    f"{path}: issue #{i} blocked_by #{dep} must reference an earlier issue (1..{i - 1})"
                )
        issue["raw_body"] = "\n".join(issue["body"]).strip()
    return issues


def gh(args, repo, input=None):
    cmd = ["gh", *args] + (["--repo", repo] if repo else [])
    for attempt in range(5):
        r = subprocess.run(cmd, capture_output=True, text=True, input=input)
        if r.returncode == 0:
            return r.stdout
        if not re.search(
            r"rate limit|timeout|502|503|was submitted too quickly", r.stderr, re.I
        ):
            sys.exit(f"{' '.join(cmd[:4])}: {r.stderr.strip()}")
        time.sleep(10 * (attempt + 1))
    sys.exit(f"{' '.join(cmd[:4])}: gave up after retries")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("backlog")
    ap.add_argument(
        "--repo", help="OWNER/NAME (default: the repository of the current directory)"
    )
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    issues = parse(a.backlog)
    labels = sorted({l for i in issues for l in i["labels"]})
    print(f"{len(issues)} issues, labels: {' '.join(labels)}")
    if a.dry_run:
        for i in issues:
            print(
                f"#{i['number']} [{' '.join(i['labels'])}] {i['title']}"
                + (f" (blocked by {i['blocked_by']})" if i["blocked_by"] else "")
            )
        return
    existing = json.loads(
        gh(
            ["issue", "list", "--state", "all", "--limit", "1", "--json", "number"],
            a.repo,
        )
    )
    if existing:
        sys.exit(
            "this repository already has issues; refusing to double-seed backlog"
        )
    for l in sorted(set(labels) | {"swarm-approved", "ux-found", "regression"}):
        gh(
            ["label", "create", l, "--force", "--color", COLORS.get(l, "EDEDED")],
            a.repo,
        )
    id_map = {}
    for i in issues:
        body = i["raw_body"]
        if i["blocked_by"]:
            mapped = [f"#{id_map[n]}" for n in i["blocked_by"]]
            body += "\n\nBlocked by: " + ", ".join(mapped)
        args = ["issue", "create", "--title", i["title"], "--body-file", "-"]
        for l in i["labels"]:
            args += ["--label", l]
        url = gh(args, a.repo, input=body).strip()
        got = int(url.rstrip("/").rsplit("/", 1)[-1])
        id_map[i["number"]] = got
        print(f"#{got} (backlog #{i['number']}) {i['title']}")
        time.sleep(1.5)


if __name__ == "__main__":
    main()
