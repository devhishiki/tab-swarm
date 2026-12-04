import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const lockSh = join(here, "lock.sh");

function which(name: string): string {
  const out = spawnSync("bash", ["-c", `command -v ${name}`], {
    encoding: "utf8",
  });
  return out.stdout.trim();
}

/**
 * Holds the lock in one process, then checks from other processes that a contender
 * times out while it is held, and that the lock is free again after release.
 */
const scenario = `
. "${lockSh}"
L="$DIR/test.lock"
ready="$DIR/ready"

( exec 9>"$L"; lock_acquire 5 || exit 10; : > "$ready"; sleep 3 ) &
holder=$!
for _ in $(seq 1 100); do [ -e "$ready" ] && break; sleep 0.1; done

( exec 9>"$L"; lock_acquire 1; echo "contended=$?" )
wait "$holder"

( exec 9>"$L"; lock_acquire 1; echo "after_holder_exit=$?" )

# explicit release lets another process in while this one keeps fd 9 open
exec 9>"$L"
lock_acquire 1; echo "acquired=$?"
( exec 9>"$L"; lock_acquire 1; echo "while_held=$?" )
lock_release
( exec 9>"$L"; lock_acquire 1; echo "after_release=$?" )
`;

describe("land.sh merge lock (lock.sh)", () => {
  let dir: string;
  let pythonOnlyPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "lock-test-"));
    // A PATH without flock (like macOS) holding just what the scenario needs.
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const python = spawnSync(
      "python3",
      ["-c", "import sys; print(sys.executable)"],
      { encoding: "utf8" },
    ).stdout.trim();
    symlinkSync(python, join(bin, "python3"));
    for (const tool of ["sleep", "seq"]) {
      symlinkSync(which(tool), join(bin, tool));
    }
    pythonOnlyPath = bin;
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(path: string): Record<string, string> {
    const result = spawnSync("/bin/bash", ["-c", scenario], {
      encoding: "utf8",
      env: { PATH: path, DIR: dir },
    });
    expect(result.stderr).toBe("");
    return Object.fromEntries(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => line.split("=") as [string, string]),
    );
  }

  const expected = {
    contended: "1",
    after_holder_exit: "0",
    acquired: "0",
    while_held: "1",
    after_release: "0",
  };

  it("works without flock via python3 fcntl (macOS)", () => {
    const flockOnPath = spawnSync("/bin/bash", ["-c", "command -v flock"], {
      env: { PATH: pythonOnlyPath },
    });
    expect(flockOnPath.status).not.toBe(0);
    expect(run(pythonOnlyPath)).toEqual(expected);
  }, 30_000);

  it.skipIf(which("flock") === "")("uses flock when it is available", () => {
    expect(run(process.env.PATH ?? "")).toEqual(expected);
  }, 30_000);

  it("reports a missing backend instead of silently skipping the lock", () => {
    const emptyBin = join(dir, "empty");
    mkdirSync(emptyBin);
    const result = spawnSync(
      "/bin/bash",
      ["-c", `. "${lockSh}"; exec 9>"${dir}/x.lock"; lock_acquire 1; echo $?`],
      { encoding: "utf8", env: { PATH: emptyBin } },
    );
    expect(result.stdout.trim()).toBe("3");
    expect(result.stderr).toContain("need flock");
  });
});
