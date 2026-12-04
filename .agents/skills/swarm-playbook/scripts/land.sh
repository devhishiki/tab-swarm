#!/usr/bin/env bash
# land.sh N [--fast]: land the approved branch issue-N on main, one landing at a time.
#
# 1. Outside the lock: rebase on origin/main and run the full check (VERIFY, default
#    `make verify`). Slow checks never hold the lock. --fast skips this step: use it only
#    to retry right after resolving a conflict that land.sh reported (exit 4), since the
#    full check runs again after the push anyway.
# 2. Inside the lock: fetch, rebase again, run only the quick check (VERIFY_FAST, default
#    `make verify-fast`) and push to main. LOCK_IN/LOCK_OUT lines time how long it was held.
#    The lock is taken with flock, or with python3's fcntl.flock where flock is missing
#    (macOS): see lock.sh. It is one file per remote on this machine (MERGE_LOCK overrides it), so every
#    working copy of the repository, shared or cloned, waits for the same lock. If that
#    rebase conflicts (main moved while step 1 ran), the rebase is aborted, the lock is
#    released at once, and land.sh exits 4: resolve outside the lock and retry with --fast.
# 3. After the push: run the full check again on what was pushed. If it fails, fix it at
#    once or file a P1 `regression` issue naming the commit.
#
# Run it from the worker's working copy with issue-N checked out. Post [merged] only after
# it exits 0. Exit codes:
# 0 landed and re-verified, 1 a check failed (nothing pushed),
# 2 the lock was not free within LOCK_WAIT seconds (run again), 3 landed but the re-check
# failed, 4 main moved and the branch conflicts with it (nothing pushed): run
#   git fetch origin && git rebase origin/main   # resolve, keeping both sides' changes
#   land.sh N --fast
set -uo pipefail
# shellcheck source=lock.sh
. "$(dirname "${BASH_SOURCE[0]}")/lock.sh"
n=$1
fast=${2:-}
VERIFY=${VERIFY:-make verify}
VERIFY_FAST=${VERIFY_FAST:-make verify-fast}
LOCK_WAIT=${LOCK_WAIT:-1800}
remote=$(git remote get-url origin)
lock=${MERGE_LOCK:-${TMPDIR:-/tmp}/swarm-merge-$(printf '%s' "$remote" | sha1sum | cut -c1-12).lock}

conflict() {
  git rebase --abort 2>/dev/null
  echo "issue-$n conflicts with main ($1). Nothing was pushed. Resolve it outside the lock:"
  echo "  git fetch origin && git rebase origin/main   # keep both sides' changes, then git add + git rebase --continue"
  echo "  then run: land.sh $n --fast"
  exit 4
}

git fetch -q origin
git rebase -q origin/main || conflict "before the full check"
if [ "$fast" != "--fast" ]; then
  $VERIFY || { echo "full check failed on issue-$n: fix it on the branch and run again"; exit 1; }
fi

exec 9>"$lock"
lock_acquire "$LOCK_WAIT"
case $? in
  0) ;;
  1) echo "merge lock not free within ${LOCK_WAIT}s: run land.sh again"; exit 2 ;;
  *) echo "cannot take the merge lock (nothing pushed)"; exit 1 ;;
esac
echo "LOCK_IN $(date +%s)"
git fetch -q origin
if ! git rebase -q origin/main; then
  echo "LOCK_OUT $(date +%s)"
  lock_release
  conflict "main moved while the full check ran"
fi
$VERIFY_FAST && git push -q origin HEAD:main
r=$?
echo "LOCK_OUT $(date +%s)"
lock_release
if [ $r -ne 0 ]; then
  echo "landing issue-$n failed inside the lock (nothing pushed): fix it and run again"; exit 1
fi

git push -q origin --delete "issue-$n" 2>/dev/null || true
sha=$(git rev-parse --short HEAD)
if ! $VERIFY; then
  echo "landed $sha but the full check now fails on main: fix it at once or file a P1 regression naming $sha"
  exit 3
fi
echo "landed issue-$n as $sha"
