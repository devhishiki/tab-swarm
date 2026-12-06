import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const testScript = join(here, "test_sweep_report.py");

describe("sweep_report.py and ux_sweep.py integration", () => {
  it("passes python3 unittest suite offline", () => {
    const res = spawnSync("python3", [testScript, "-v"], {
      encoding: "utf8",
    });
    if (res.status !== 0) {
      throw new Error(`python3 unittest failed:\n${res.stdout}\n${res.stderr}`);
    }
    expect(res.status).toBe(0);
  });
});
