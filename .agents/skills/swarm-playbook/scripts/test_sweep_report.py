import ast
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))
import sweep_report  # noqa: E402


def _load_ux_sweep_fns(*names):
    ux_path = SCRIPTS_DIR / "ux_sweep.py"
    tree = ast.parse(ux_path.read_text(encoding="utf-8"), filename=str(ux_path))
    fn_nodes = [
        n
        for n in tree.body
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in names
    ]
    module = ast.Module(body=fn_nodes, type_ignores=[])
    ns = {"re": re, "subprocess": subprocess}
    exec(compile(module, str(ux_path), "exec"), ns)
    return ns


class SweepReportTests(unittest.TestCase):
    def test_renders_complete_self_contained_infographic(self):
        payload = {
            "timestamp": "2026-12-06T12:30:00Z",
            "commit_sha": "71116af",
            "repo": "devhishiki/tab-swarm",
            "duration_seconds": 754.2,
            "since": "2026-12-06T10:00:00Z",
            "agents": 4,
            "ready_count": 2,
            "seeds_count": 1,
            "quota": {"used": 5, "limit": 15, "remaining": 10},
            "journeys": [
                {
                    "index": 1,
                    "name": "Signaling health & allowlist",
                    "tag": "sweep-1230-1",
                    "filed": [],
                    "reopened": [],
                    "summary": "All /healthz and 401/403 checks passed.",
                },
                {
                    "index": 2,
                    "name": "Admin web UI & PKCE auth",
                    "tag": "sweep-1230-2",
                    "filed": [19],
                    "reopened": [12],
                    "summary": "Found missing error banner when server unreachable.",
                },
                {
                    "index": 3,
                    "name": "Extension MV3 bundle check",
                    "tag": "sweep-1230-3",
                    "filed": [],
                    "reopened": [],
                    "summary": "ended early: TimeoutError",
                    "error": True,
                },
            ],
            "issues": [
                {
                    "number": 19,
                    "title": "Admin dashboard shows blank card on offline API",
                    "state": "open",
                    "labels": [{"name": "ux-found"}, {"name": "P1"}],
                    "url": "https://github.com/devhishiki/tab-swarm/issues/19",
                },
                {
                    "number": 12,
                    "title": "Regression in fragment URL cleanup",
                    "state": "open",
                    "labels": [{"name": "regression"}, {"name": "P0"}],
                    "url": "https://github.com/devhishiki/tab-swarm/issues/12",
                },
            ],
        }
        doc = sweep_report.render_sweep_report(payload)

        self.assertTrue(doc.startswith("<!DOCTYPE html>"))
        self.assertIn("71116af", doc)
        self.assertIn("2026-12-06T12:30:00Z", doc)
        self.assertIn("12m 34s", doc)
        self.assertIn("5 / 15", doc)
        self.assertIn("sweep-1230-1", doc)
        self.assertIn("sweep-1230-2", doc)
        self.assertIn("https://github.com/devhishiki/tab-swarm/issues/19", doc)
        self.assertIn("https://github.com/devhishiki/tab-swarm/issues/12", doc)
        self.assertIn("https://github.com/devhishiki/tab-swarm/commit/71116af", doc)
        self.assertIn("<svg", doc)
        self.assertIn("P0", doc)
        self.assertIn("P1", doc)
        self.assertIn("regression", doc)

        lower = doc.lower()
        for forbidden in (
            "<script",
            "https://cdn",
            "http://cdn",
            "fonts.googleapis",
            "localstorage",
            "sessionstorage",
            "eval(",
            "new function",
            "dangerouslysetinnerhtml",
            "javascript:",
        ):
            self.assertNotIn(forbidden, lower)

    def test_escapes_xss_payloads_and_rejects_unsafe_urls(self):
        xss = '<script>alert("xss")</script><img src=x onerror=alert(1)>'
        payload = {
            "timestamp": f"2026-12-06T12:00:00Z {xss}",
            "commit_sha": xss,
            "repo": "devhishiki/tab-swarm",
            "skipped": xss,
            "journeys": [
                {
                    "index": 1,
                    "name": f"Journey {xss}",
                    "tag": f"tag-{xss}",
                    "filed": [77],
                    "summary": f"Summary {xss}",
                }
            ],
            "issues": [
                {
                    "number": 77,
                    "title": f"Title {xss}",
                    "state": "open",
                    "labels": [{"name": xss}],
                    "url": "javascript:alert(1)",
                }
            ],
        }
        doc = sweep_report.render_sweep_report(payload)
        self.assertNotIn("<script>alert", doc)
        self.assertNotIn("<img src=x", doc)
        self.assertNotIn("javascript:alert(1)", doc)
        self.assertIn("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;", doc)
        # Safe fallback link constructed from owner/repo when explicit url is unsafe
        self.assertIn("https://github.com/devhishiki/tab-swarm/issues/77", doc)

    def test_empty_issues_and_missing_metadata_do_not_invent_data(self):
        payload = {
            "timestamp": "2026-12-06T12:00:00Z",
            "filed": [99],
            "agents": 1,
            "minutes": 3,
        }
        doc = sweep_report.render_sweep_report(payload)
        self.assertIn("#99", doc)
        self.assertIn("メタデータ未取得 / Title unavailable", doc)
        self.assertIn("3m", doc)

        clean_payload = {
            "timestamp": "2026-12-06T12:00:00Z",
            "journeys": [
                {"index": 1, "name": "Health", "tag": "sweep-0001-1", "filed": [], "summary": "OK"}
            ],
        }
        clean_doc = sweep_report.render_sweep_report(clean_payload)
        self.assertIn("新規・再オープン Issue なし", clean_doc)
        self.assertIn("問題なし / Clean", clean_doc)

    def test_write_report_files_preserves_latest_when_skipped_if_exists(self):
        with tempfile.TemporaryDirectory() as tmp:
            reports_dir = Path(tmp) / "reports"
            normal = {
                "timestamp": "2026-12-06T12:00:00Z",
                "journeys": [
                    {"index": 1, "name": "Core", "tag": "t-1", "filed": [], "summary": "All good"}
                ],
            }
            p1, latest = sweep_report.write_report_files(
                normal, reports_dir, stamp="20261206-120000", is_skipped=False
            )
            self.assertTrue(p1.exists())
            self.assertTrue(latest.exists())
            self.assertIn("All good", latest.read_text(encoding="utf-8"))

            skipped = {
                "timestamp": "2026-12-06T12:10:00Z",
                "skipped": "the last sweep began 10 min ago",
            }
            p2, latest2 = sweep_report.write_report_files(
                skipped, reports_dir, stamp="20261206-121000", is_skipped=True
            )
            self.assertTrue(p2.exists())
            self.assertIn("the last sweep began 10 min ago", p2.read_text(encoding="utf-8"))
            # latest.html keeps the last real sweep rather than being clobbered by a skipped check
            self.assertIn("All good", latest2.read_text(encoding="utf-8"))

    def test_cli_renders_json_to_html(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            in_json = tmp_dir / "summary.json"
            out_html = tmp_dir / "nested" / "report.html"
            in_json.write_text(
                json.dumps(
                    {
                        "timestamp": "2026-12-06T13:00:00Z",
                        "commit_sha": "abc1234",
                        "repo": "devhishiki/tab-swarm",
                        "filed": [25],
                        "agents": 2,
                        "minutes": 6,
                    }
                ),
                encoding="utf-8",
            )
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS_DIR / "sweep_report.py"),
                    "--input",
                    str(in_json),
                    "--output",
                    str(out_html),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            html_out = out_html.read_text(encoding="utf-8")
            self.assertIn("abc1234", html_out)
            self.assertIn("https://github.com/devhishiki/tab-swarm/issues/25", html_out)

    def test_ux_sweep_exception_fallback_filters_by_exact_found_by_tag(self):
        ns = _load_ux_sweep_fns("filter_agent_issues")
        filter_fn = ns["filter_agent_issues"]

        issues = [
            {"number": 101, "body": "Details here\n\nFound by: sweep-1200-1"},
            {"number": 102, "body": "Details here\n\nFound by: sweep-1200-10"},
            {"number": 103, "body": "Mentions sweep-1200-1 in prose without attribution"},
            {"number": 104, "body": "Found by: sweep-1200-1\nMore notes"},
            {"number": 105, "body": None},
        ]
        self.assertEqual(filter_fn(issues, "sweep-1200-1"), [101, 104])
        self.assertEqual(filter_fn(issues, "sweep-1200-10"), [102])

    def test_ux_sweep_integrates_report_generation(self):
        ux_text = (SCRIPTS_DIR / "ux_sweep.py").read_text(encoding="utf-8")
        tree = ast.parse(ux_text, filename="ux_sweep.py")
        self.assertIsNotNone(tree)
        self.assertIn("import sweep_report", ux_text)
        self.assertIn("write_sweep_reports", ux_text)
        self.assertIn('"report": report_path', ux_text)
        self.assertIn("--json", ux_text)
        self.assertIn("number,body", ux_text)


if __name__ == "__main__":
    unittest.main()
