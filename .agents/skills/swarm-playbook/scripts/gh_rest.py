#!/usr/bin/env python3
"""
Shared GitHub CLI wrapper with Python REST fallback when `gh` fails TLS (x509).

On macOS behind an HTTPS proxy + `SSL_CERT_FILE`, Go's `gh` CLI ignores `SSL_CERT_FILE`
and fails x509 certificate verification. When `gh` fails with a TLS error, this module
falls back to `urllib.request` using `ssl.create_default_context(cafile=SSL_CERT_FILE)`
and an in-memory token from `GH_TOKEN`/`GITHUB_TOKEN` or `gh auth token`.

Tokens are kept strictly in memory and are never printed, logged, or included in errors.
"""

from __future__ import annotations

import json
import os
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Sequence

GITHUB_API_BASE = "https://api.github.com"

_TLS_ERROR_RE = re.compile(
    r"x509:|failed to verify certificate|certificate is not trusted|"
    r"certificate signed by unknown authority|\btls:\s",
    re.IGNORECASE,
)
_NEXT_LINK_RE = re.compile(r'<([^>]+)>\s*;\s*rel="next"')
_GITHUB_REMOTE_RE = re.compile(
    r"(?:^https?://github\.com/|^ssh://git@github\.com/|^git@github\.com:)"
    r"([^/]+)/([^/]+?)(?:\.git)?/?$"
)


class GhFallbackError(RuntimeError):
    """Error raised when `gh` or its REST fallback fails (never contains tokens)."""


def is_tls_error(stderr: str) -> bool:
    """Return True if `stderr` looks like a Go/gh x509 TLS verification failure."""
    return bool(_TLS_ERROR_RE.search(stderr or ""))


def parse_github_remote(url: str) -> tuple[str, str]:
    """Extract `(owner, repo)` from a GitHub HTTPS or SSH remote URL."""
    match = _GITHUB_REMOTE_RE.match(url.strip())
    if not match:
        raise GhFallbackError("Cannot determine GitHub owner/repo from origin remote")
    return match.group(1), match.group(2)


def resolve_owner_repo(cwd: str | os.PathLike[str] | None = None) -> tuple[str, str]:
    """Resolve `(owner, repo)` from `git remote get-url origin`."""
    proc = subprocess.run(
        ["git", "remote", "get-url", "origin"],
        capture_output=True,
        text=True,
        timeout=10,
        cwd=cwd,
    )
    if proc.returncode != 0:
        raise GhFallbackError("Failed to read git origin remote")
    return parse_github_remote(proc.stdout)


def get_token(
    cwd: str | os.PathLike[str] | None = None,
    env: dict[str, str] | os.Environ | None = None,
) -> str | None:
    """Read GitHub token in memory from env or `gh auth token` (local, no network)."""
    source = os.environ if env is None else env
    for key in ("GH_TOKEN", "GITHUB_TOKEN"):
        val = source.get(key, "").strip()
        if val:
            return val
    try:
        proc = subprocess.run(
            ["gh", "auth", "token"],
            capture_output=True,
            text=True,
            timeout=10,
            cwd=cwd,
        )
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    token = proc.stdout.strip()
    return token or None


def build_ssl_context(
    env: dict[str, str] | os.Environ | None = None,
) -> ssl.SSLContext:
    """Create an SSLContext honoring `SSL_CERT_FILE` when set."""
    source = os.environ if env is None else env
    cert_file = source.get("SSL_CERT_FILE", "").strip()
    if cert_file:
        return ssl.create_default_context(cafile=cert_file)
    return ssl.create_default_context()


def parse_next_link(link_header: str | None) -> str | None:
    """Return the `rel="next"` URL from a GitHub `Link` header if it targets `api.github.com`."""
    if not link_header:
        return None
    match = _NEXT_LINK_RE.search(link_header)
    if not match:
        return None
    url = match.group(1)
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.netloc != "api.github.com":
        return None
    return url


class GitHubRestClient:
    """Minimal GitHub REST client honoring `SSL_CERT_FILE` and `HTTPS_PROXY`."""

    def __init__(
        self,
        *,
        cwd: str | os.PathLike[str] | None = None,
        token: str | None = None,
        token_provider: Callable[[], str | None] | None = None,
        repo_resolver: Callable[[], tuple[str, str]] | None = None,
        opener: Callable[[urllib.request.Request, int], Any] | None = None,
        env: dict[str, str] | os.Environ | None = None,
        timeout: int = 30,
    ) -> None:
        self._cwd = cwd
        self._env = os.environ if env is None else env
        self._timeout = timeout
        self._token = token
        self._token_loaded = token is not None
        self._token_provider = token_provider or (lambda: get_token(cwd=self._cwd, env=self._env))
        self._repo_resolver = repo_resolver or (lambda: resolve_owner_repo(cwd=self._cwd))
        self._owner_repo: tuple[str, str] | None = None
        if opener is not None:
            self._opener = opener
        else:
            ssl_ctx = build_ssl_context(self._env)
            url_opener = urllib.request.build_opener(
                urllib.request.HTTPSHandler(context=ssl_ctx)
            )
            self._opener = lambda req, t: url_opener.open(req, timeout=t)

    def _get_token(self) -> str | None:
        if not self._token_loaded:
            self._token = self._token_provider()
            self._token_loaded = True
        return self._token

    def owner_repo(self) -> tuple[str, str]:
        if self._owner_repo is None:
            self._owner_repo = self._repo_resolver()
        return self._owner_repo

    def _resolve_url(self, endpoint: str) -> str:
        if "{owner}" in endpoint or "{repo}" in endpoint:
            owner, repo = self.owner_repo()
            endpoint = endpoint.replace("{owner}", owner).replace("{repo}", repo)
        if endpoint.startswith("https://"):
            parsed = urllib.parse.urlparse(endpoint)
            if parsed.netloc != "api.github.com":
                raise GhFallbackError("Refusing to send request outside api.github.com")
            return endpoint
        return f"{GITHUB_API_BASE}/{endpoint.lstrip('/')}"

    def request_raw(
        self,
        method: str,
        endpoint: str,
        *,
        body: Any = None,
    ) -> tuple[int, Any, str | None]:
        url = self._resolve_url(endpoint)
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "tab-swarm-playbook",
        }
        token = self._get_token()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data: bytes | None = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self._opener(req, self._timeout) as resp:
                status = getattr(resp, "status", 200)
                raw = resp.read().decode("utf-8")
                link = resp.headers.get("Link") if hasattr(resp, "headers") else None
                parsed = json.loads(raw) if raw.strip() else None
                return status, parsed, link
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                err_raw = exc.read().decode("utf-8", errors="replace")
                err_json = json.loads(err_raw) if err_raw.strip() else {}
                if isinstance(err_json, dict) and "message" in err_json:
                    detail = str(err_json["message"])
            except Exception:
                detail = ""
            raise GhFallbackError(
                f"GitHub API {method} {urllib.parse.urlparse(url).path} failed ({exc.code})"
                + (f": {detail}" if detail else "")
            ) from None
        except urllib.error.URLError as exc:
            raise GhFallbackError(
                f"GitHub API {method} {urllib.parse.urlparse(url).path} network error: {exc.reason}"
            ) from None

    def api(self, endpoint: str, *, paginate: bool = False) -> Any:
        if not paginate:
            _, data, _ = self.request_raw("GET", endpoint)
            return data
        items: list[Any] = []
        next_url: str | None = endpoint
        while next_url is not None:
            _, page, link = self.request_raw("GET", next_url)
            if isinstance(page, list):
                items.extend(page)
            elif page is not None:
                return page
            next_url = parse_next_link(link)
        return items

    def list_issues(
        self,
        *,
        state: str = "open",
        label: str | None = None,
        search: str | None = None,
        limit: int = 100,
        fields: Sequence[str] | None = None,
    ) -> list[dict[str, Any]]:
        owner, repo = self.owner_repo()
        collected: list[dict[str, Any]] = []
        if search:
            parts = [f"repo:{owner}/{repo}", "is:issue"]
            if state in ("open", "closed"):
                parts.append(f"is:{state}")
            if label:
                parts.append(f'label:"{label}"')
            parts.append(search)
            q = urllib.parse.quote(" ".join(parts), safe="")
            per_page = min(100, max(1, limit))
            next_url: str | None = f"search/issues?q={q}&per_page={per_page}"
            while next_url is not None and len(collected) < limit:
                _, page, link = self.request_raw("GET", next_url)
                for item in (page or {}).get("items", []):
                    if "pull_request" in item:
                        continue
                    collected.append(item)
                    if len(collected) >= limit:
                        break
                next_url = parse_next_link(link) if len(collected) < limit else None
        else:
            params: dict[str, str] = {"state": state, "per_page": "100"}
            if label:
                params["labels"] = label
            qs = urllib.parse.urlencode(params)
            next_url = f"repos/{owner}/{repo}/issues?{qs}"
            while next_url is not None and len(collected) < limit:
                _, page, link = self.request_raw("GET", next_url)
                if not isinstance(page, list):
                    break
                for item in page:
                    if "pull_request" in item:
                        continue
                    collected.append(item)
                    if len(collected) >= limit:
                        break
                next_url = parse_next_link(link) if len(collected) < limit else None

        if not fields:
            return collected
        return [_project_issue_fields(item, fields) for item in collected]

    def label_create(self, name: str, *, color: str, force: bool = False) -> None:
        owner, repo = self.owner_repo()
        try:
            self.request_raw(
                "POST",
                f"repos/{owner}/{repo}/labels",
                body={"name": name, "color": color},
            )
        except GhFallbackError as exc:
            if force and "(422)" in str(exc):
                encoded = urllib.parse.quote(name, safe="")
                self.request_raw(
                    "PATCH",
                    f"repos/{owner}/{repo}/labels/{encoded}",
                    body={"color": color},
                )
            else:
                raise

    def issue_add_label(self, issue_number: int, label: str) -> None:
        owner, repo = self.owner_repo()
        self.request_raw(
            "POST",
            f"repos/{owner}/{repo}/issues/{issue_number}/labels",
            body={"labels": [label]},
        )

    def issue_remove_label(self, issue_number: int, label: str) -> None:
        owner, repo = self.owner_repo()
        encoded = urllib.parse.quote(label, safe="")
        try:
            self.request_raw(
                "DELETE",
                f"repos/{owner}/{repo}/issues/{issue_number}/labels/{encoded}",
            )
        except GhFallbackError as exc:
            if "(404)" not in str(exc):
                raise

    def issue_view(
        self, issue_number: int, *, fields: Sequence[str] | None = None
    ) -> dict[str, Any]:
        owner, repo = self.owner_repo()
        _, data, _ = self.request_raw("GET", f"repos/{owner}/{repo}/issues/{issue_number}")
        if not fields:
            return data
        return _project_issue_fields(data, fields)

    def issue_create(
        self,
        *,
        title: str,
        body: str = "",
        labels: Sequence[str] = (),
    ) -> str:
        owner, repo = self.owner_repo()
        payload: dict[str, Any] = {"title": title, "body": body}
        clean_labels = [lbl.strip() for lbl in labels if lbl.strip()]
        if clean_labels:
            payload["labels"] = clean_labels
        _, data, _ = self.request_raw(
            "POST",
            f"repos/{owner}/{repo}/issues",
            body=payload,
        )
        return str((data or {}).get("html_url") or "")

    def issue_reopen(self, issue_number: int, *, comment: str | None = None) -> str:
        owner, repo = self.owner_repo()
        _, data, _ = self.request_raw(
            "PATCH",
            f"repos/{owner}/{repo}/issues/{issue_number}",
            body={"state": "open"},
        )
        if comment:
            self.request_raw(
                "POST",
                f"repos/{owner}/{repo}/issues/{issue_number}/comments",
                body={"body": comment},
            )
        return str((data or {}).get("html_url") or "")


def _project_issue_fields(issue: dict[str, Any], fields: Sequence[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for field in fields:
        if field == "createdAt":
            out["createdAt"] = issue.get("createdAt") or issue.get("created_at")
        elif field == "updatedAt":
            out["updatedAt"] = issue.get("updatedAt") or issue.get("updated_at")
        elif field == "closedAt":
            out["closedAt"] = issue.get("closedAt") or issue.get("closed_at")
        elif field == "url":
            out["url"] = issue.get("html_url") or issue.get("url")
        else:
            out[field] = issue.get(field)
    return out


def _run_gh(
    args: Sequence[str],
    *,
    cwd: str | os.PathLike[str] | None = None,
    timeout: int = 120,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["gh", *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=cwd,
    )


def _parse_gh_command(args: Sequence[str]) -> tuple[str, dict[str, Any]]:
    """Map supported `gh` CLI invocations to REST operations."""
    if not args:
        raise GhFallbackError("Empty gh command")
    cmd = args[0]
    if cmd == "api":
        paginate = "--paginate" in args[1:]
        rest = [a for a in args[1:] if a != "--paginate"]
        if len(rest) != 1:
            raise GhFallbackError("Unsupported gh api arguments for fallback")
        return "api", {"endpoint": rest[0], "paginate": paginate}
    if cmd == "issue" and len(args) >= 2:
        sub = args[1]
        if sub == "list":
            opts: dict[str, Any] = {
                "state": "open",
                "label": None,
                "search": None,
                "limit": 30,
                "fields": None,
            }
            it = iter(args[2:])
            for arg in it:
                if arg == "--state":
                    opts["state"] = next(it)
                elif arg == "--label":
                    opts["label"] = next(it)
                elif arg == "--search":
                    opts["search"] = next(it)
                elif arg == "--limit":
                    opts["limit"] = int(next(it))
                elif arg == "--json":
                    opts["fields"] = [f.strip() for f in next(it).split(",") if f.strip()]
                else:
                    raise GhFallbackError(f"Unsupported gh issue list option: {arg}")
            return "issue_list", opts
        if sub == "view" and len(args) >= 3:
            num = int(args[2])
            fields: list[str] = []
            it = iter(args[3:])
            for arg in it:
                if arg == "--json":
                    fields = [f.strip() for f in next(it).split(",") if f.strip()]
                else:
                    raise GhFallbackError(f"Unsupported gh issue view option: {arg}")
            return "issue_view", {"number": num, "fields": fields}
        if sub == "create":
            title: str | None = None
            body = ""
            labels: list[str] = []
            it = iter(args[2:])
            try:
                for arg in it:
                    if arg in ("--title", "-t"):
                        title = next(it)
                    elif arg in ("--body", "-b"):
                        body = next(it)
                    elif arg in ("--label", "-l"):
                        raw_labels = next(it)
                        labels.extend(
                            part.strip()
                            for part in raw_labels.split(",")
                            if part.strip()
                        )
                    else:
                        raise GhFallbackError(
                            f"Unsupported gh issue create option: {arg}"
                        )
            except StopIteration:
                raise GhFallbackError("Missing value for gh issue create option") from None
            if not title:
                raise GhFallbackError("gh issue create requires --title")
            return "issue_create", {"title": title, "body": body, "labels": labels}
        if sub == "reopen" and len(args) >= 3:
            try:
                num = int(args[2])
            except ValueError:
                raise GhFallbackError(f"Invalid issue number: {args[2]}") from None
            comment: str | None = None
            it = iter(args[3:])
            try:
                for arg in it:
                    if arg in ("--comment", "-c"):
                        comment = next(it)
                    else:
                        raise GhFallbackError(
                            f"Unsupported gh issue reopen option: {arg}"
                        )
            except StopIteration:
                raise GhFallbackError("Missing value for gh issue reopen option") from None
            return "issue_reopen", {"number": num, "comment": comment}
        if sub == "edit" and len(args) >= 3:
            num = int(args[2])
            add_labels: list[str] = []
            remove_labels: list[str] = []
            it = iter(args[3:])
            for arg in it:
                if arg == "--add-label":
                    add_labels.append(next(it))
                elif arg == "--remove-label":
                    remove_labels.append(next(it))
                else:
                    raise GhFallbackError(f"Unsupported gh issue edit option: {arg}")
            return "issue_edit", {
                "number": num,
                "add_labels": add_labels,
                "remove_labels": remove_labels,
            }
    if cmd == "label" and len(args) >= 3 and args[1] == "create":
        name = args[2]
        color = "ededed"
        force = False
        it = iter(args[3:])
        for arg in it:
            if arg == "--color":
                color = next(it)
            elif arg == "--force":
                force = True
            else:
                raise GhFallbackError(f"Unsupported gh label create option: {arg}")
        return "label_create", {"name": name, "color": color, "force": force}
    raise GhFallbackError(f"Unsupported gh subcommand for fallback: {cmd}")


def run_gh_or_fallback(
    args: Sequence[str],
    *,
    cwd: str | os.PathLike[str] | None = None,
    timeout: int = 120,
    gh_runner: Callable[..., subprocess.CompletedProcess[str]] = _run_gh,
    client_factory: Callable[[], GitHubRestClient] | None = None,
) -> str:
    """
    Execute `gh <args>`. If `gh` fails with an x509/TLS error, execute the equivalent
    GitHub REST call via `GitHubRestClient` and return stdout (JSON string for queries).
    """
    proc = gh_runner(args, cwd=cwd, timeout=timeout)
    if proc.returncode == 0:
        return proc.stdout
    if not is_tls_error(proc.stderr):
        raise GhFallbackError(
            f"gh {' '.join(args[:3])}: {proc.stderr.strip()[:200]}"
        )

    op, params = _parse_gh_command(args)
    client = client_factory() if client_factory is not None else GitHubRestClient(cwd=cwd)
    if op == "api":
        return json.dumps(client.api(params["endpoint"], paginate=params["paginate"]))
    if op == "issue_list":
        return json.dumps(client.list_issues(**params))
    if op == "issue_view":
        return json.dumps(client.issue_view(params["number"], fields=params["fields"]))
    if op == "issue_create":
        return client.issue_create(
            title=params["title"],
            body=params["body"],
            labels=params["labels"],
        )
    if op == "issue_reopen":
        return client.issue_reopen(params["number"], comment=params["comment"])
    if op == "issue_edit":
        for label in params["add_labels"]:
            client.issue_add_label(params["number"], label)
        for label in params["remove_labels"]:
            client.issue_remove_label(params["number"], label)
        return ""
    if op == "label_create":
        client.label_create(
            params["name"], color=params["color"], force=params["force"]
        )
        return ""
    raise GhFallbackError(f"Unhandled fallback op: {op}")


def parse_json_or_paginated(raw: str) -> Any:
    """Parse JSON or concatenated JSON arrays (as produced by `gh api --paginate`)."""
    stripped = raw.strip()
    if not stripped:
        return []
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        items: list[Any] = []
        dec = json.JSONDecoder()
        idx = 0
        while idx < len(stripped):
            obj, idx = dec.raw_decode(stripped, idx)
            if isinstance(obj, list):
                items.extend(obj)
            else:
                items.append(obj)
            while idx < len(stripped) and stripped[idx].isspace():
                idx += 1
        return items


def gh_json(
    *args: str,
    cwd: str | os.PathLike[str] | None = None,
    timeout: int = 120,
) -> Any:
    """Run a JSON-returning `gh` command (with TLS REST fallback) and parse output."""
    out = run_gh_or_fallback(args, cwd=cwd, timeout=timeout)
    return parse_json_or_paginated(out)


def main(argv: Sequence[str] | None = None) -> int:
    cli_args = list(sys.argv[1:] if argv is None else argv)
    if not cli_args:
        sys.stderr.write("Usage: gh_rest.py <gh-subcommand> [args...]\n")
        return 2
    try:
        out = run_gh_or_fallback(cli_args)
    except GhFallbackError as exc:
        sys.stderr.write(f"{exc}\n")
        return 1
    if out:
        sys.stdout.write(out)
        if not out.endswith("\n"):
            sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
