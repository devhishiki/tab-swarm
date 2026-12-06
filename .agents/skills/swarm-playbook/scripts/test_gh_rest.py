import ast
import io
import json
import os
import subprocess
import sys
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gh_rest  # noqa: E402


class FakeResponse:
    def __init__(self, payload, *, status=200, headers=None):
        self.status = status
        self._body = json.dumps(payload).encode("utf-8")
        self.headers = headers or {}

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class FakeOpener:
    def __init__(self, handler):
        self.handler = handler
        self.requests = []

    def __call__(self, req, timeout):
        self.requests.append(
            {
                "method": req.get_method(),
                "url": req.full_url,
                "headers": dict(req.header_items()),
                "body": json.loads(req.data.decode("utf-8")) if req.data else None,
                "timeout": timeout,
            }
        )
        return self.handler(req)


class GhRestTests(unittest.TestCase):
    def test_parse_github_remote(self):
        for url in (
            "https://github.com/devhishiki/tab-swarm.git",
            "https://github.com/devhishiki/tab-swarm",
            "git@github.com:devhishiki/tab-swarm.git",
            "ssh://git@github.com/devhishiki/tab-swarm.git",
        ):
            self.assertEqual(gh_rest.parse_github_remote(url), ("devhishiki", "tab-swarm"))
        with self.assertRaises(gh_rest.GhFallbackError):
            gh_rest.parse_github_remote("https://gitlab.com/a/b.git")

    def test_is_tls_error(self):
        self.assertTrue(
            gh_rest.is_tls_error(
                'Get "https://api.github.com/x": tls: failed to verify certificate: x509: “api.github.com” certificate is not trusted'
            )
        )
        self.assertTrue(gh_rest.is_tls_error("x509: certificate signed by unknown authority"))
        self.assertFalse(gh_rest.is_tls_error("gh: HTTP 404: Not Found"))
        self.assertFalse(gh_rest.is_tls_error(""))

    def test_build_ssl_context_honors_ssl_cert_file(self):
        with mock.patch("ssl.create_default_context") as create_ctx:
            gh_rest.build_ssl_context({"SSL_CERT_FILE": "/tmp/proxy-ca.pem"})
            create_ctx.assert_called_once_with(cafile="/tmp/proxy-ca.pem")
        with mock.patch("ssl.create_default_context") as create_ctx:
            gh_rest.build_ssl_context({})
            create_ctx.assert_called_once_with()

    def test_parse_next_link_restricts_to_api_github(self):
        self.assertEqual(
            gh_rest.parse_next_link(
                '<https://api.github.com/repositories/1/issues?page=2>; rel="next", '
                '<https://api.github.com/repositories/1/issues?page=5>; rel="last"'
            ),
            "https://api.github.com/repositories/1/issues?page=2",
        )
        self.assertIsNone(
            gh_rest.parse_next_link('<https://evil.example.com/x>; rel="next"')
        )
        self.assertIsNone(gh_rest.parse_next_link(None))

    def test_pagination_and_pr_filtering(self):
        def handler(req):
            if "page=2" in req.full_url:
                return FakeResponse(
                    [
                        {"number": 2, "title": "PR", "pull_request": {}},
                        {"number": 3, "title": "Issue 3", "created_at": "2026-12-01T00:00:00Z"},
                    ]
                )
            return FakeResponse(
                [{"number": 1, "title": "Issue 1", "created_at": "2026-12-01T00:00:00Z"}],
                headers={
                    "Link": '<https://api.github.com/repos/o/r/issues?state=all&per_page=100&page=2>; rel="next"'
                },
            )

        opener = FakeOpener(handler)
        client = gh_rest.GitHubRestClient(
            token="secret-tok-123",
            repo_resolver=lambda: ("o", "r"),
            opener=opener,
        )
        issues = client.list_issues(state="all", fields=["number", "createdAt"])
        self.assertEqual(
            issues,
            [
                {"number": 1, "createdAt": "2026-12-01T00:00:00Z"},
                {"number": 3, "createdAt": "2026-12-01T00:00:00Z"},
            ],
        )
        self.assertEqual(
            opener.requests[0]["headers"]["Authorization"],
            "Bearer secret-tok-123",
        )

    def test_label_operations_and_token_redaction_on_errors(self):
        secret = "tok_test_value_not_a_real_secret"

        def handler(req):
            method = req.get_method()
            if method == "POST" and req.full_url.endswith("/labels"):
                raise urllib.error.HTTPError(
                    req.full_url,
                    422,
                    "Unprocessable Entity",
                    {},
                    io.BytesIO(b'{"message":"Validation Failed"}'),
                )
            if method == "PATCH" and req.full_url.endswith("/labels/claimed%3Adev-1"):
                return FakeResponse({"name": "claimed:dev-1"})
            if method == "DELETE":
                raise urllib.error.HTTPError(
                    req.full_url, 404, "Not Found", {}, io.BytesIO(b'{"message":"Not Found"}')
                )
            if method == "GET":
                raise urllib.error.URLError("bad gateway")
            return FakeResponse({})

        opener = FakeOpener(handler)
        client = gh_rest.GitHubRestClient(
            token=secret,
            repo_resolver=lambda: ("o", "r"),
            opener=opener,
        )
        client.label_create("claimed:dev-1", color="BFD4F2", force=True)
        self.assertEqual(opener.requests[-1]["method"], "PATCH")
        client.issue_remove_label(5, "claimed:dev-1")

        with self.assertRaises(gh_rest.GhFallbackError) as ctx:
            client.api("repos/{owner}/{repo}/issues/5")
        self.assertNotIn(secret, str(ctx.exception))

    def test_run_gh_or_fallback_behavior(self):
        calls = []

        def ok_runner(args, **_kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, stdout='[{"number":1}]', stderr="")

        out = gh_rest.run_gh_or_fallback(
            ["api", "repos/{owner}/{repo}/issues/1"],
            gh_runner=ok_runner,
            client_factory=lambda: self.fail("should not fall back when gh succeeds"),
        )
        self.assertEqual(out, '[{"number":1}]')

        def non_tls_fail(args, **_kwargs):
            return subprocess.CompletedProcess(args, 1, stdout="", stderr="HTTP 404: Not Found")

        with self.assertRaises(gh_rest.GhFallbackError):
            gh_rest.run_gh_or_fallback(
                ["api", "repos/{owner}/{repo}/issues/1"],
                gh_runner=non_tls_fail,
                client_factory=lambda: self.fail("should not fall back on non-TLS error"),
            )

        def tls_fail(args, **_kwargs):
            return subprocess.CompletedProcess(
                args,
                1,
                stdout="",
                stderr='Get "https://api.github.com/...": tls: failed to verify certificate: x509: certificate is not trusted',
            )

        opener = FakeOpener(
            lambda req: FakeResponse(
                {"labels": [{"name": "claimed:dev-1"}]}
                if req.get_method() == "GET"
                else {}
            )
        )
        client = gh_rest.GitHubRestClient(
            token="tok",
            repo_resolver=lambda: ("devhishiki", "tab-swarm"),
            opener=opener,
        )
        view_out = gh_rest.run_gh_or_fallback(
            ["issue", "view", "13", "--json", "labels"],
            gh_runner=tls_fail,
            client_factory=lambda: client,
        )
        self.assertEqual(json.loads(view_out), {"labels": [{"name": "claimed:dev-1"}]})

        gh_rest.run_gh_or_fallback(
            ["issue", "edit", "13", "--add-label", "claimed:dev-1"],
            gh_runner=tls_fail,
            client_factory=lambda: client,
        )
        self.assertEqual(
            opener.requests[-1]["url"],
            "https://api.github.com/repos/devhishiki/tab-swarm/issues/13/labels",
        )
        self.assertEqual(opener.requests[-1]["body"], {"labels": ["claimed:dev-1"]})

    def test_parse_json_or_paginated(self):
        self.assertEqual(
            gh_rest.parse_json_or_paginated('[{"number":1}]\n[{"number":2}]'),
            [{"number": 1}, {"number": 2}],
        )
        self.assertEqual(gh_rest.parse_json_or_paginated(""), [])


    def test_issue_create_reopen_and_search_fallback(self):
        def tls_fail(args, **_kwargs):
            return subprocess.CompletedProcess(
                args,
                1,
                stdout="",
                stderr='Get "https://api.github.com/...": tls: failed to verify certificate: x509: certificate is not trusted',
            )

        def handler(req):
            method = req.get_method()
            if method == "POST" and req.full_url.endswith("/issues"):
                return FakeResponse(
                    {"number": 99, "html_url": "https://github.com/devhishiki/tab-swarm/issues/99"},
                    status=201,
                )
            if method == "PATCH" and req.full_url.endswith("/issues/99"):
                return FakeResponse(
                    {"number": 99, "state": "open", "html_url": "https://github.com/devhishiki/tab-swarm/issues/99"}
                )
            if method == "POST" and req.full_url.endswith("/issues/99/comments"):
                return FakeResponse({"id": 500}, status=201)
            if method == "GET" and "/search/issues?" in req.full_url:
                return FakeResponse(
                    {
                        "items": [
                            {
                                "number": 42,
                                "title": "Search hit",
                                "state": "closed",
                                "html_url": "https://github.com/devhishiki/tab-swarm/issues/42",
                            },
                            {
                                "number": 43,
                                "title": "PR hit",
                                "pull_request": {},
                                "html_url": "https://github.com/devhishiki/tab-swarm/pull/43",
                            },
                        ]
                    }
                )
            return FakeResponse({})

        opener = FakeOpener(handler)
        client = gh_rest.GitHubRestClient(
            token="tok",
            repo_resolver=lambda: ("devhishiki", "tab-swarm"),
            opener=opener,
        )

        created_url = gh_rest.run_gh_or_fallback(
            [
                "issue",
                "create",
                "--title",
                "Broken login",
                "--body",
                "Steps to reproduce",
                "--label",
                "ux-found",
                "--label",
                "P2,regression",
            ],
            gh_runner=tls_fail,
            client_factory=lambda: client,
        )
        self.assertEqual(created_url, "https://github.com/devhishiki/tab-swarm/issues/99")
        self.assertEqual(
            opener.requests[-1]["body"],
            {
                "title": "Broken login",
                "body": "Steps to reproduce",
                "labels": ["ux-found", "P2", "regression"],
            },
        )

        with self.assertRaises(gh_rest.GhFallbackError):
            gh_rest.run_gh_or_fallback(
                ["issue", "create", "--body", "missing title"],
                gh_runner=tls_fail,
                client_factory=lambda: client,
            )

        reopen_url = gh_rest.run_gh_or_fallback(
            ["issue", "reopen", "99", "--comment", "Still failing on main"],
            gh_runner=tls_fail,
            client_factory=lambda: client,
        )
        self.assertEqual(reopen_url, "https://github.com/devhishiki/tab-swarm/issues/99")
        self.assertEqual(opener.requests[-2]["method"], "PATCH")
        self.assertEqual(opener.requests[-2]["body"], {"state": "open"})
        self.assertEqual(opener.requests[-1]["method"], "POST")
        self.assertEqual(opener.requests[-1]["body"], {"body": "Still failing on main"})

        search_raw = gh_rest.run_gh_or_fallback(
            [
                "issue",
                "list",
                "--state",
                "closed",
                "--search",
                "closed:>=2026-12-06T00:00:00Z",
                "--json",
                "number,title,url",
            ],
            gh_runner=tls_fail,
            client_factory=lambda: client,
        )
        self.assertIn("is%3Aclosed", opener.requests[-1]["url"])
        self.assertIn("closed%3A%3E%3D2026-12-06T00%3A00%3A00Z", opener.requests[-1]["url"])
        self.assertEqual(
            json.loads(search_raw),
            [
                {
                    "number": 42,
                    "title": "Search hit",
                    "url": "https://github.com/devhishiki/tab-swarm/issues/42",
                }
            ],
        )

    def test_ux_sweep_prompt_uses_gh_rest_and_pnpm_install(self):
        ux_path = Path(__file__).resolve().parent / "ux_sweep.py"
        tree = ast.parse(ux_path.read_text(), filename=str(ux_path))
        fn_nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "prompt"]
        self.assertEqual(len(fn_nodes), 1)
        module = ast.Module(body=fn_nodes, type_ignores=[])
        ns = {"REPO": Path("/repo"), "SECONDS": 1500}
        exec(compile(module, str(ux_path), "exec"), ns)

        rendered = ns["prompt"]("make run", "Admin Web", 3, "sweep-1234-1", "2026-12-06T00:00:00Z", "")
        self.assertIn('PATH="/opt/homebrew/bin:$PATH" pnpm install --frozen-lockfile --prefer-offline', rendered)
        self.assertIn("inside `/tmp/sweep-1234-1`", rendered)
        self.assertIn("python3 /repo/.agents/skills/swarm-playbook/scripts/gh_rest.py issue list --state closed --search", rendered)
        self.assertIn("python3 /repo/.agents/skills/swarm-playbook/scripts/gh_rest.py issue reopen", rendered)
        self.assertIn("python3 /repo/.agents/skills/swarm-playbook/scripts/gh_rest.py issue create", rendered)
        self.assertIn("python3 /repo/.agents/skills/swarm-playbook/scripts/gh_rest.py issue list --state all --search", rendered)


if __name__ == "__main__":
    unittest.main()
