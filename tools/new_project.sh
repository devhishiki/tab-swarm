#!/usr/bin/env bash
# new_project.sh TEMPLATE_DIR BACKLOG.md OWNER/NAME [--private]
# Create a GitHub repository from a template directory, install the swarm-playbook skill
# into it, push, and file the backlog as issues #1..#N. Prints the local path at the end.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
tmpl=$(cd "$1" && pwd) backlog=$(cd "$(dirname "$2")" && pwd)/$(basename "$2") slug=$3
vis=--public; [[ ${4:-} == --private ]] && vis=--private
dir=${WORKDIR:-$PWD}/$(basename "$slug")
[[ -e $dir ]] && { echo "$dir already exists" >&2; exit 1; }

cp -r "$tmpl" "$dir"
mkdir -p "$dir/.agents/skills" "$dir/.agents/swarm"
cp -r "$here/.agents/skills/swarm-playbook" "$dir/.agents/skills/"
[[ -f $dir/.agents/swarm/sweep.md ]] || cp "$here/.agents/skills/swarm-playbook/templates/sweep.md" "$dir/.agents/swarm/sweep.md"
printf '.agents/swarm/.sweep_last\n__pycache__/\n*.egg-info/\n.venv/\n' >> "$dir/.gitignore"

cd "$dir"
git init -q -b main
git add -A
git commit -q -m "Start from the template, with the swarm-playbook skill"
gh repo create "$slug" "$vis" --source . --push >/dev/null
python3 "$here/tools/seed_issues.py" "$backlog" --repo "$slug"
echo
echo "Ready: $dir"
echo "Next: cd $dir && agy, then type the /swarm line from the example's README."
