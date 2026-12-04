#!/usr/bin/env bash
# Merge-lock helpers, sourced by land.sh. The lock is an exclusive flock on fd 9, which the
# caller opens first (`exec 9>"$lock"`).
#
# Linux: util-linux `flock`. macOS ships no `flock`, so fall back to python3's fcntl.flock on
# the inherited fd 9. Both are BSD-style locks tied to the open file description, so the
# lock outlives the short-lived python3 process and is held until lock_release (or until
# fd 9 is closed).

# lock_acquire SECONDS: wait up to SECONDS for the lock. 0 = taken, 1 = not free in time,
# 3 = neither flock nor python3 is available.
lock_acquire() {
  if command -v flock >/dev/null 2>&1; then
    flock -w "$1" 9 && return 0
    return 1
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    echo "need flock (util-linux) or python3 to take the merge lock" >&2
    return 3
  fi
  python3 - "$1" <<'PY'
import fcntl
import sys
import time

deadline = time.monotonic() + float(sys.argv[1])
while True:
    try:
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(0)
    except OSError:
        if time.monotonic() >= deadline:
            sys.exit(1)
        time.sleep(0.2)
PY
}

# lock_release: drop the lock taken by lock_acquire.
lock_release() {
  if command -v flock >/dev/null 2>&1; then
    flock -u 9
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import fcntl; fcntl.flock(9, fcntl.LOCK_UN)'
  fi
}
