#!/usr/bin/env python3
"""
Self-contained, offline-safe HTML infographic generator for ux_sweep.py runs.

Renders pure HTML + inline CSS + inline SVG charts with zero external CDNs,
zero JavaScript, zero web storage, and strict HTML-escaping of all dynamic data.

CLI usage:
    python3 sweep_report.py --input summary.json --output report.html
"""

from __future__ import annotations

import argparse
import datetime
import html
import json
import math
import pathlib
import re
import sys
import urllib.parse
from typing import Any

_VALID_STATUSES = {"passed", "issues_filed", "failed", "skipped"}
_SEVERITY_ORDER = ("P0", "P1", "P2", "Unspecified")
_REPO_SLUG_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def esc(value: Any) -> str:
    """Strictly HTML-escape any dynamic value including quotes."""
    if value is None:
        return ""
    return html.escape(str(value), quote=True)


def safe_http_url(url: Any) -> str | None:
    """Return URL only if it is an http(s) URL, else None (blocks javascript:/data:)."""
    if not isinstance(url, str):
        return None
    stripped = url.strip()
    if not stripped:
        return None
    parsed = urllib.parse.urlparse(stripped)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    return stripped


def issue_github_url(number: int, repo: str, explicit_url: Any = None) -> str | None:
    """Resolve a safe GitHub issue URL from explicit metadata or owner/repo slug."""
    safe = safe_http_url(explicit_url)
    if safe:
        return safe
    if repo and _REPO_SLUG_RE.match(repo):
        return f"https://github.com/{repo}/issues/{number}"
    return None


def commit_github_url(commit_sha: str, repo: str) -> str | None:
    """Resolve a safe GitHub commit URL if repo slug and commit SHA look valid."""
    if not commit_sha or not repo or not _REPO_SLUG_RE.match(repo):
        return None
    if not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit_sha.strip()):
        return None
    return f"https://github.com/{repo}/commit/{commit_sha.strip()}"


def format_duration(duration_seconds: Any, minutes: Any) -> str:
    """Format duration cleanly without inventing data when absent."""
    if isinstance(duration_seconds, (int, float)) and duration_seconds >= 0:
        total = int(round(duration_seconds))
        mins, secs = divmod(total, 60)
        hrs, mins = divmod(mins, 60)
        if hrs > 0:
            return f"{hrs}h {mins}m {secs}s"
        if mins > 0:
            return f"{mins}m {secs}s"
        return f"{secs}s"
    if isinstance(minutes, (int, float)) and minutes >= 0:
        return f"{int(round(minutes))}m"
    return "—"


def _coerce_int_list(values: Any) -> list[int]:
    if not isinstance(values, list):
        return []
    out: list[int] = []
    seen: set[int] = set()
    for item in values:
        if isinstance(item, int) and not isinstance(item, bool) and item not in seen:
            out.append(item)
            seen.add(item)
    return out


def _extract_label_names(raw_labels: Any) -> list[str]:
    if not isinstance(raw_labels, list):
        return []
    names: list[str] = []
    for lbl in raw_labels:
        if isinstance(lbl, str) and lbl.strip():
            names.append(lbl.strip())
        elif isinstance(lbl, dict):
            name = lbl.get("name")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    return names


def _classify_severity(labels: list[str]) -> str:
    upper = {lbl.upper(): lbl for lbl in labels}
    for sev in ("P0", "P1", "P2"):
        if sev in upper:
            return sev
    return "Unspecified"


def _normalize_journey(raw: dict[str, Any], idx: int) -> dict[str, Any]:
    filed = _coerce_int_list(raw.get("filed"))
    reopened = _coerce_int_list(raw.get("reopened"))
    summary = str(raw.get("summary") or "").strip()
    raw_status = str(raw.get("status") or "").strip().lower()
    has_error = bool(raw.get("error") or raw.get("_error")) or summary.lower().startswith(
        "ended early:"
    )

    if raw_status in _VALID_STATUSES:
        status = raw_status
    elif has_error:
        status = "failed"
    elif filed or reopened:
        status = "issues_filed"
    else:
        status = "passed"

    return {
        "index": int(raw.get("index") or idx + 1),
        "name": str(raw.get("name") or f"Journey {idx + 1}"),
        "tag": str(raw.get("tag") or f"agent-{idx + 1}"),
        "status": status,
        "summary": summary or "—",
        "filed": filed,
        "reopened": reopened,
    }


def normalize_report_data(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize rich or minimal sweep summary payloads into a canonical report dict."""
    repo = str(raw.get("repo") or "").strip()
    commit_sha = str(raw.get("commit_sha") or raw.get("commit") or "").strip()
    timestamp = str(raw.get("timestamp") or "").strip()
    if not timestamp:
        timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    skip_reason = str(raw.get("skipped") or raw.get("skip_reason") or "").strip()
    since = str(raw.get("since") or "").strip()
    duration_seconds = raw.get("duration_seconds")
    minutes = raw.get("minutes")

    raw_journeys = raw.get("journeys")
    journeys: list[dict[str, Any]] = []
    if isinstance(raw_journeys, list):
        journeys = [
            _normalize_journey(j, idx)
            for idx, j in enumerate(raw_journeys)
            if isinstance(j, dict)
        ]

    def _build_issue_entry(num: int, item: dict[str, Any] | None = None, *, action: str = "filed") -> dict[str, Any]:
        src = item or {}
        labels = _extract_label_names(src.get("labels"))
        return {
            "number": num,
            "title": str(src.get("title") or "").strip(),
            "state": str(src.get("state") or "").strip().lower(),
            "labels": labels,
            "severity": str(src.get("severity") or _classify_severity(labels)),
            "url": issue_github_url(num, repo, src.get("url")),
            "action": str(src.get("action") or action),
            "found_by": str(src.get("found_by") or "").strip(),
            "journey": str(src.get("journey") or "").strip(),
        }

    issue_map: dict[int, dict[str, Any]] = {}
    raw_issues = raw.get("issues")
    issue_items = (
        [(item.get("number"), item) for item in raw_issues if isinstance(item, dict)]
        if isinstance(raw_issues, list)
        else list(raw_issues.items())
        if isinstance(raw_issues, dict)
        else []
    )
    for raw_num, item in issue_items:
        if not isinstance(item, dict):
            continue
        candidate = item.get("number") if item.get("number") is not None else raw_num
        if isinstance(candidate, bool):
            continue
        try:
            num = int(candidate)
        except (TypeError, ValueError):
            continue
        issue_map[num] = _build_issue_entry(num, item)

    filed_set: set[int] = set(_coerce_int_list(raw.get("filed")))
    reopened_set: set[int] = set(_coerce_int_list(raw.get("reopened")))
    for j in journeys:
        for action, nums, target_set in (
            ("filed", j["filed"], filed_set),
            ("reopened", j["reopened"], reopened_set),
        ):
            for num in nums:
                target_set.add(num)
                entry = issue_map.setdefault(num, _build_issue_entry(num, action=action))
                if action == "reopened":
                    entry["action"] = "reopened"
                entry["found_by"] = entry["found_by"] or j["tag"]
                entry["journey"] = entry["journey"] or j["name"]
                entry["url"] = entry["url"] or issue_github_url(num, repo)

    for num in sorted(filed_set | reopened_set):
        default_action = "reopened" if num in reopened_set and num not in filed_set else "filed"
        entry = issue_map.setdefault(num, _build_issue_entry(num, action=default_action))
        if num in reopened_set and num not in filed_set:
            entry["action"] = "reopened"

    issues_sorted = [issue_map[n] for n in sorted(issue_map)]

    passed_count = sum(1 for j in journeys if j["status"] == "passed")
    issues_journey_count = sum(1 for j in journeys if j["status"] == "issues_filed")
    failed_count = sum(1 for j in journeys if j["status"] == "failed")
    total_journeys = len(journeys)
    agents_count = raw.get("agents") if isinstance(raw.get("agents"), int) else total_journeys

    quota_raw = raw.get("quota") if isinstance(raw.get("quota"), dict) else {}
    quota_used = quota_raw.get("used")
    quota_limit = quota_raw.get("limit")
    quota_remaining = quota_raw.get("remaining")
    if isinstance(quota_used, int) and isinstance(quota_limit, int) and quota_remaining is None:
        quota_remaining = max(0, quota_limit - quota_used)

    if skip_reason:
        overall_status = "skipped"
    elif failed_count > 0:
        overall_status = "failed"
    elif filed_set or reopened_set or issues_journey_count > 0:
        overall_status = "issues_filed"
    else:
        overall_status = "passed"

    return {
        "repo": repo,
        "commit_sha": commit_sha,
        "timestamp": timestamp,
        "since": since,
        "duration_text": format_duration(duration_seconds, minutes),
        "overall_status": overall_status,
        "skip_reason": skip_reason,
        "agents_count": agents_count,
        "ready_count": raw.get("ready_count"),
        "seeds_count": raw.get("seeds_count"),
        "journeys": journeys,
        "total_journeys": total_journeys,
        "passed_count": passed_count,
        "issues_journey_count": issues_journey_count,
        "failed_count": failed_count,
        "filed_numbers": sorted(filed_set),
        "reopened_numbers": sorted(reopened_set),
        "issues": issues_sorted,
        "issue_map": issue_map,
        "quota": {
            "used": quota_used,
            "limit": quota_limit,
            "remaining": quota_remaining,
        },
    }


def _status_meta(status: str) -> tuple[str, str, str]:
    """Return (css_class, English label, Japanese label) for a status."""
    mapping = {
        "passed": ("status-passed", "PASSED", "合格"),
        "issues_filed": ("status-warn", "ISSUES FILED", "問題検出"),
        "failed": ("status-fail", "FAILED", "エラー"),
        "skipped": ("status-skip", "SKIPPED", "スキップ"),
    }
    return mapping.get(status, ("status-skip", status.upper(), status))


def _label_chip_class(label: str) -> str:
    low = label.lower()
    if low == "p0":
        return "badge badge-p0"
    if low == "p1":
        return "badge badge-p1"
    if low == "p2":
        return "badge badge-p2"
    if low == "regression":
        return "badge badge-regression"
    if low == "ux-found":
        return "badge badge-ux"
    return "badge badge-neutral"


def _render_donut_svg(data: dict[str, Any]) -> str:
    total = data["total_journeys"]
    segments = [
        ("Passed / 合格", data["passed_count"], "#10b981"),
        ("Issues Filed / 問題検出", data["issues_journey_count"], "#f59e0b"),
        ("Failed / エラー", data["failed_count"], "#f43f5e"),
    ]
    r = 52
    cx = 72
    cy = 72
    circumference = 2.0 * math.pi * r

    circles: list[str] = [
        f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="#e2e8f0" stroke-width="18" />'
    ]
    if total > 0:
        offset = 0.0
        for label, count, color in segments:
            if count <= 0:
                continue
            dash = (count / total) * circumference
            circles.append(
                f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" '
                f'stroke="{color}" stroke-width="18" stroke-linecap="butt" '
                f'stroke-dasharray="{dash:.2f} {circumference:.2f}" '
                f'stroke-dashoffset="{-offset:.2f}" '
                f'transform="rotate(-90 {cx} {cy})">'
                f"<title>{esc(label)}: {count}</title></circle>"
            )
            offset += dash
        center_main = f"{round((data['passed_count'] / total) * 100)}%"
        center_sub = f"{data['passed_count']}/{total} 合格"
    else:
        center_main = "—"
        center_sub = "0 journeys"

    legend_rows = []
    for label, count, color in segments:
        pct = f"{round((count / total) * 100)}%" if total > 0 else "0%"
        legend_rows.append(
            f'<div class="legend-row">'
            f'<span class="legend-dot" style="background:{color}"></span>'
            f'<span class="legend-label">{esc(label)}</span>'
            f'<span class="legend-val">{count} <small>({pct})</small></span>'
            f"</div>"
        )

    return (
        '<div class="chart-flex">'
        '<svg class="donut-svg" viewBox="0 0 144 144" width="144" height="144" role="img" '
        'aria-label="Journey distribution chart">'
        + "".join(circles)
        + f'<text x="{cx}" y="{cy - 2}" text-anchor="middle" class="donut-main">{esc(center_main)}</text>'
        f'<text x="{cx}" y="{cy + 16}" text-anchor="middle" class="donut-sub">{esc(center_sub)}</text>'
        "</svg>"
        f'<div class="legend-list">{"".join(legend_rows)}</div>'
        "</div>"
    )


def _render_issue_bars_svg(data: dict[str, Any]) -> str:
    issues = data["issues"]
    if not issues:
        return (
            '<div class="empty-box">'
            "<strong>新規・再オープン Issue なし / No issues filed or reopened</strong>"
            "<span>このスイープではユーザー向けの問題は起票されませんでした。</span>"
            "</div>"
        )

    sev_counts = {k: 0 for k in _SEVERITY_ORDER}
    cat_counts = {"ux-found": 0, "regression": 0, "reopened": 0}
    for iss in issues:
        sev = iss["severity"] if iss["severity"] in sev_counts else "Unspecified"
        sev_counts[sev] += 1
        lower_labels = {lbl.lower() for lbl in iss["labels"]}
        if "regression" in lower_labels:
            cat_counts["regression"] += 1
        if "ux-found" in lower_labels:
            cat_counts["ux-found"] += 1
        if iss["action"] == "reopened":
            cat_counts["reopened"] += 1

    rows = [
        ("P0 (最優先)", sev_counts["P0"], "#be123c"),
        ("P1 (高)", sev_counts["P1"], "#ea580c"),
        ("P2 (通常)", sev_counts["P2"], "#d97706"),
        ("Severity 未設定", sev_counts["Unspecified"], "#64748b"),
        ("regression", cat_counts["regression"], "#7c3aed"),
        ("ux-found", cat_counts["ux-found"], "#2563eb"),
        ("reopened (再オープン)", cat_counts["reopened"], "#0d9488"),
    ]
    max_val = max((c for _, c, _ in rows), default=1) or 1
    row_h = 26
    svg_h = len(rows) * row_h + 8
    label_w = 138
    bar_max_w = 175
    svg_w = 360

    bars: list[str] = []
    for idx, (label, count, color) in enumerate(rows):
        y = idx * row_h + 6
        bar_w = (count / max_val) * bar_max_w if count > 0 else 0
        bars.append(
            f'<text x="0" y="{y + 14}" class="bar-label">{esc(label)}</text>'
            f'<rect x="{label_w}" y="{y + 3}" width="{bar_max_w}" height="14" rx="7" fill="#f1f5f9" />'
            + (
                f'<rect x="{label_w}" y="{y + 3}" width="{max(6.0, bar_w):.1f}" height="14" rx="7" fill="{color}">'
                f"<title>{esc(label)}: {count}</title></rect>"
                if count > 0
                else ""
            )
            + f'<text x="{label_w + bar_max_w + 10}" y="{y + 14}" class="bar-val">{count}</text>'
        )

    return (
        f'<svg class="bars-svg" viewBox="0 0 {svg_w} {svg_h}" width="100%" '
        f'role="img" aria-label="Issue severity and category breakdown">'
        + "".join(bars)
        + "</svg>"
    )


def _render_issue_pill(num: int, issue_map: dict[int, dict[str, Any]], *, prefix: str = "") -> str:
    info = issue_map.get(num, {})
    url = info.get("url")
    title = info.get("title") or ""
    labels = info.get("labels") or []
    sev = next((lbl for lbl in labels if lbl.upper() in ("P0", "P1", "P2")), "")
    tag_text = f"{prefix}#{num}" + (f" · {sev}" if sev else "")
    title_attr = f' title="{esc(title)}"' if title else ""
    if url:
        return (
            f'<a class="issue-pill" href="{esc(url)}" target="_blank" '
            f'rel="noopener noreferrer"{title_attr}>{esc(tag_text)}</a>'
        )
    return f'<span class="issue-pill issue-pill-plain"{title_attr}>{esc(tag_text)}</span>'


def _render_journey_cards(data: dict[str, Any]) -> str:
    journeys = data["journeys"]
    if not journeys:
        if data["skip_reason"]:
            return (
                '<div class="empty-box">'
                "<strong>スイープはスキップされました / Sweep Skipped</strong>"
                f"<span>理由: {esc(data['skip_reason'])}</span>"
                "</div>"
            )
        return (
            '<div class="empty-box">'
            "<strong>ジャーニー詳細なし / No per-journey breakdown provided</strong>"
            "<span>入力サマリーにジャーニー単位の詳細が含まれていません。</span>"
            "</div>"
        )

    cards: list[str] = []
    for j in journeys:
        cls, en_lbl, jp_lbl = _status_meta(j["status"])
        pills = [
            _render_issue_pill(n, data["issue_map"]) for n in j["filed"]
        ] + [
            _render_issue_pill(n, data["issue_map"], prefix="reopened ") for n in j["reopened"]
        ]
        if pills:
            issues_html = '<div class="journey-issues">' + "".join(pills) + "</div>"
        else:
            issues_html = '<div class="journey-issues"><span class="clean-pill">問題なし / Clean</span></div>'

        cards.append(
            f'<article class="journey-card {cls}">'
            '<div class="journey-head">'
            f'<span class="status-badge {cls}">{esc(jp_lbl)} · {esc(en_lbl)}</span>'
            f'<span class="agent-tag">{esc(j["tag"])}</span>'
            "</div>"
            f'<h3 class="journey-title">#{j["index"]} {esc(j["name"])}</h3>'
            f'<p class="journey-summary">{esc(j["summary"])}</p>'
            f"{issues_html}"
            "</article>"
        )
    return '<div class="journey-grid">' + "".join(cards) + "</div>"


def _render_issue_table(data: dict[str, Any]) -> str:
    issues = data["issues"]
    if not issues:
        return (
            '<div class="empty-box">'
            "<strong>対象 Issue なし / No filed or reopened issues</strong>"
            "<span>詳細テーブルに表示する Issue はありません。</span>"
            "</div>"
        )

    rows: list[str] = []
    for iss in issues:
        num = iss["number"]
        num_cell = (
            f'<a class="issue-link" href="{esc(iss["url"])}" target="_blank" '
            f'rel="noopener noreferrer">#{num}</a>'
            if iss.get("url")
            else f"#{num}"
        )
        action_label = "再オープン / Reopened" if iss["action"] == "reopened" else "新規起票 / Filed"
        title_html = (
            esc(iss["title"])
            if iss["title"]
            else '<span class="muted">メタデータ未取得 / Title unavailable</span>'
        )
        sev_badge = (
            f'<span class="{_label_chip_class(iss["severity"])}">{esc(iss["severity"])}</span>'
            if iss["severity"] != "Unspecified"
            else '<span class="muted">—</span>'
        )
        other_labels = [
            lbl for lbl in iss["labels"] if lbl.upper() not in ("P0", "P1", "P2")
        ]
        labels_html = (
            "".join(
                f'<span class="{_label_chip_class(lbl)}">{esc(lbl)}</span>'
                for lbl in other_labels
            )
            if other_labels
            else '<span class="muted">—</span>'
        )
        state_val = iss["state"] or "—"
        found_by = iss["found_by"] or "—"

        rows.append(
            "<tr>"
            f'<td class="mono">{num_cell}</td>'
            f"<td>{esc(action_label)}</td>"
            f"<td>{title_html}</td>"
            f"<td>{sev_badge}</td>"
            f'<td class="label-cell">{labels_html}</td>'
            f'<td class="mono">{esc(state_val)}</td>'
            f'<td class="mono">{esc(found_by)}</td>'
            "</tr>"
        )

    return (
        '<div class="table-wrap">'
        "<table>"
        "<thead><tr>"
        "<th>Issue</th>"
        "<th>種別 / Action</th>"
        "<th>タイトル / Title</th>"
        "<th>重要度 / Severity</th>"
        "<th>ラベル / Labels</th>"
        "<th>状態 / State</th>"
        "<th>検出元 / Agent</th>"
        "</tr></thead>"
        f'<tbody>{"".join(rows)}</tbody>'
        "</table>"
        "</div>"
    )


def render_sweep_report(raw_data: dict[str, Any]) -> str:
    """Render a complete, offline-safe HTML infographic report from sweep data."""
    data = normalize_report_data(raw_data)
    overall_cls, overall_en, overall_jp = _status_meta(data["overall_status"])

    commit_sha = data["commit_sha"] or "—"
    commit_url = commit_github_url(data["commit_sha"], data["repo"])
    commit_html = (
        f'<a class="hero-link" href="{esc(commit_url)}" target="_blank" '
        f'rel="noopener noreferrer">{esc(commit_sha)}</a>'
        if commit_url
        else esc(commit_sha)
    )

    repo_html = esc(data["repo"]) if data["repo"] else "—"
    since_pill = (
        f'<div class="meta-pill"><span>再検証起点 / Since</span><strong>{esc(data["since"])}</strong></div>'
        if data["since"]
        else ""
    )
    skip_banner = (
        f'<div class="skip-banner"><strong>スキップ理由 / Skipped:</strong> {esc(data["skip_reason"])}</div>'
        if data["skip_reason"]
        else ""
    )

    total_j = data["total_journeys"]
    pass_rate = f"{round((data['passed_count'] / total_j) * 100)}%" if total_j > 0 else "—"
    queue_sub = (
        f"Ready: {data['ready_count']} · Seeds: {data['seeds_count']}"
        if data["ready_count"] is not None and data["seeds_count"] is not None
        else f"Agents: {data['agents_count']}"
    )

    q_used = data["quota"]["used"]
    q_limit = data["quota"]["limit"]
    q_rem = data["quota"]["remaining"]
    if isinstance(q_used, int) and isinstance(q_limit, int) and q_limit > 0:
        quota_val = f"{q_used} / {q_limit}"
        quota_pct = min(100, max(0, round((q_used / q_limit) * 100)))
        quota_sub = (
            f'<div class="quota-bar"><span style="width:{quota_pct}%"></span></div>'
            f'<small>残り枠 / Remaining: {q_rem if q_rem is not None else max(0, q_limit - q_used)}</small>'
        )
    else:
        quota_val = "—"
        quota_sub = "<small>Quota 情報なし</small>"

    return f"""<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>UX Sweep Report — {esc(data["timestamp"])}</title>
<style>
:root {{
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --text: #0f172a;
  --muted: #475569;
  --subtle: #64748b;
  --emerald: #059669;
  --emerald-bg: #ecfdf5;
  --emerald-bd: #a7f3d0;
  --amber: #d97706;
  --amber-bg: #fffbeb;
  --amber-bd: #fde68a;
  --rose: #e11d48;
  --rose-bg: #fff1f2;
  --rose-bd: #fecdd3;
  --slate-bg: #f1f5f9;
  --slate-bd: #cbd5e1;
  --indigo: #4f46e5;
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}}
.container {{
  max-width: 1180px;
  margin: 0 auto;
  padding: 28px 20px 48px;
}}
.mono {{
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
}}
.muted {{ color: var(--subtle); }}
.hero {{
  background: linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #312e81 100%);
  color: #f8fafc;
  border-radius: 18px;
  padding: 26px 28px;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
  margin-bottom: 22px;
}}
.hero-top {{
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}}
.hero h1 {{
  margin: 0;
  font-size: 1.55rem;
  font-weight: 700;
  letter-spacing: -0.02em;
}}
.hero-sub {{
  margin: 4px 0 0;
  color: #cbd5e1;
  font-size: 0.92rem;
}}
.status-badge {{
  display: inline-flex;
  align-items: center;
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  border: 1px solid transparent;
}}
.status-passed {{ background: var(--emerald-bg); color: var(--emerald); border-color: var(--emerald-bd); }}
.status-warn {{ background: var(--amber-bg); color: var(--amber); border-color: var(--amber-bd); }}
.status-fail {{ background: var(--rose-bg); color: var(--rose); border-color: var(--rose-bd); }}
.status-skip {{ background: var(--slate-bg); color: var(--muted); border-color: var(--slate-bd); }}
.meta-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
  margin-top: 16px;
}}
.meta-pill {{
  background: rgba(255, 255, 255, 0.09);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  padding: 10px 14px;
}}
.meta-pill span {{
  display: block;
  font-size: 0.75rem;
  color: #cbd5e1;
}}
.meta-pill strong {{
  display: block;
  margin-top: 2px;
  font-size: 0.98rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}}
.hero-link {{
  color: #93c5fd;
  text-decoration: underline;
}}
.skip-banner {{
  background: var(--amber-bg);
  border: 1px solid var(--amber-bd);
  color: #92400e;
  border-radius: 12px;
  padding: 12px 16px;
  margin-bottom: 20px;
  font-size: 0.94rem;
}}
.kpi-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 14px;
  margin-bottom: 22px;
}}
.kpi-card {{
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 16px 18px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}}
.kpi-label {{
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--muted);
}}
.kpi-val {{
  font-size: 1.85rem;
  font-weight: 800;
  margin: 4px 0 2px;
  letter-spacing: -0.02em;
}}
.kpi-val.emerald {{ color: var(--emerald); }}
.kpi-val.amber {{ color: var(--amber); }}
.kpi-val.rose {{ color: var(--rose); }}
.kpi-sub {{
  font-size: 0.78rem;
  color: var(--subtle);
}}
.quota-bar {{
  height: 7px;
  background: #e2e8f0;
  border-radius: 999px;
  overflow: hidden;
  margin: 6px 0 4px;
}}
.quota-bar span {{
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #4f46e5, #06b6d4);
  border-radius: 999px;
}}
.charts-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}}
.panel {{
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 20px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  margin-bottom: 22px;
}}
.charts-grid .panel {{ margin-bottom: 0; }}
.section-title {{
  margin: 0 0 14px;
  font-size: 1.05rem;
  font-weight: 700;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}}
.section-title small {{
  font-weight: 500;
  color: var(--subtle);
  font-size: 0.82rem;
}}
.chart-flex {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 20px;
}}
.donut-main {{
  font-size: 22px;
  font-weight: 800;
  fill: #0f172a;
}}
.donut-sub {{
  font-size: 11px;
  fill: #64748b;
}}
.legend-list {{
  flex: 1;
  min-width: 170px;
  display: grid;
  gap: 10px;
}}
.legend-row {{
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.88rem;
}}
.legend-dot {{
  width: 11px;
  height: 11px;
  border-radius: 999px;
  flex-shrink: 0;
}}
.legend-label {{ flex: 1; color: var(--muted); }}
.legend-val {{ font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
.bar-label {{ font-size: 11.5px; fill: #334155; font-weight: 600; }}
.bar-val {{ font-size: 12px; fill: #0f172a; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
.journey-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 14px;
}}
.journey-card {{
  border: 1px solid var(--border);
  border-left-width: 5px;
  border-radius: 12px;
  padding: 16px;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.journey-card.status-passed {{ border-left-color: var(--emerald); }}
.journey-card.status-warn {{ border-left-color: var(--amber); }}
.journey-card.status-fail {{ border-left-color: var(--rose); }}
.journey-head {{
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}}
.agent-tag {{
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78rem;
  color: var(--muted);
  background: var(--slate-bg);
  padding: 3px 8px;
  border-radius: 6px;
}}
.journey-title {{
  margin: 0;
  font-size: 0.96rem;
  font-weight: 700;
}}
.journey-summary {{
  margin: 0;
  font-size: 0.88rem;
  color: var(--muted);
  flex: 1;
  word-break: break-word;
}}
.journey-issues {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}}
.issue-pill {{
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  text-decoration: none;
  background: #eef2ff;
  color: #3730a3;
  border: 1px solid #c7d2fe;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}}
.issue-pill:hover {{ background: #e0e7ff; }}
.issue-pill-plain {{ background: var(--slate-bg); color: var(--muted); border-color: var(--slate-bd); }}
.clean-pill {{
  font-size: 0.78rem;
  color: var(--emerald);
  background: var(--emerald-bg);
  border: 1px solid var(--emerald-bd);
  padding: 2px 9px;
  border-radius: 999px;
  font-weight: 600;
}}
.table-wrap {{ overflow-x: auto; }}
table {{
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88rem;
}}
th, td {{
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}}
th {{
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--muted);
  background: #f8fafc;
}}
.issue-link {{
  color: var(--indigo);
  font-weight: 700;
  text-decoration: none;
}}
.issue-link:hover {{ text-decoration: underline; }}
.label-cell {{
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}}
.badge {{
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
}}
.badge-p0 {{ background: #ffe4e6; color: #9f1239; }}
.badge-p1 {{ background: #ffedd5; color: #9a3412; }}
.badge-p2 {{ background: #fef3c7; color: #92400e; }}
.badge-regression {{ background: #f3e8ff; color: #6b21a8; }}
.badge-ux {{ background: #dbeafe; color: #1e40af; }}
.badge-neutral {{ background: #f1f5f9; color: #334155; }}
.empty-box {{
  background: #f8fafc;
  border: 1px dashed var(--slate-bd);
  border-radius: 12px;
  padding: 18px;
  text-align: center;
  color: var(--muted);
  display: grid;
  gap: 4px;
}}
footer {{
  margin-top: 24px;
  text-align: center;
  font-size: 0.78rem;
  color: var(--subtle);
}}
</style>
</head>
<body>
<div class="container">
  <header class="hero">
    <div class="hero-top">
      <div>
        <h1>UX Sweep レポート / UX Sweep Infographic</h1>
        <p class="hero-sub">E2E ユーザージャーニー自動検証サマリー</p>
      </div>
      <span class="status-badge {overall_cls}">{esc(overall_jp)} · {esc(overall_en)}</span>
    </div>
    <div class="meta-grid">
      <div class="meta-pill"><span>テスト対象 Commit / Tested main</span><strong>{commit_html}</strong></div>
      <div class="meta-pill"><span>実行日時 / Timestamp (UTC)</span><strong>{esc(data["timestamp"])}</strong></div>
      <div class="meta-pill"><span>所要時間 / Duration</span><strong>{esc(data["duration_text"])}</strong></div>
      <div class="meta-pill"><span>リポジトリ / Repository</span><strong>{repo_html}</strong></div>
      {since_pill}
    </div>
  </header>

  {skip_banner}

  <section class="kpi-grid" aria-label="KPI summary cards">
    <div class="kpi-card">
      <div class="kpi-label">実行ジャーニー / Journeys Run</div>
      <div class="kpi-val">{total_j}</div>
      <div class="kpi-sub">{esc(queue_sub)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">合格 / Passed</div>
      <div class="kpi-val emerald">{data["passed_count"]}</div>
      <div class="kpi-sub">合格率 / Pass rate: {esc(pass_rate)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">問題検出・エラー / Issues &amp; Failed</div>
      <div class="kpi-val rose">{data["issues_journey_count"] + data["failed_count"]}</div>
      <div class="kpi-sub">問題検出: {data["issues_journey_count"]} · エラー: {data["failed_count"]}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">新規起票 / Issues Filed</div>
      <div class="kpi-val amber">{len(data["filed_numbers"])}</div>
      <div class="kpi-sub">再オープン / Reopened: {len(data["reopened_numbers"])}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">時間あたり起票枠 / Hourly Quota</div>
      <div class="kpi-val">{esc(quota_val)}</div>
      <div class="kpi-sub">{quota_sub}</div>
    </div>
  </section>

  <section class="charts-grid" aria-label="Visual distribution charts">
    <div class="panel">
      <h2 class="section-title">ジャーニー結果分布 <small>Journey Outcome Distribution</small></h2>
      {_render_donut_svg(data)}
    </div>
    <div class="panel">
      <h2 class="section-title">Issue 重要度・種別内訳 <small>Severity &amp; Category Breakdown</small></h2>
      {_render_issue_bars_svg(data)}
    </div>
  </section>

  <section class="panel">
    <h2 class="section-title">ジャーニー別検証結果 <small>Journey-by-Journey Breakdown ({total_j})</small></h2>
    {_render_journey_cards(data)}
  </section>

  <section class="panel">
    <h2 class="section-title">起票・再オープン Issue 一覧 <small>Issue Breakdown ({len(data["issues"])})</small></h2>
    {_render_issue_table(data)}
  </section>

  <footer>
    Offline self-contained report generated by <code>sweep_report.py</code> · Timestamp: {esc(data["timestamp"])}
  </footer>
</div>
</body>
</html>
"""


def write_report_files(
    raw_data: dict[str, Any],
    reports_dir: pathlib.Path,
    *,
    stamp: str | None = None,
    is_skipped: bool = False,
) -> tuple[pathlib.Path, pathlib.Path]:
    """Render HTML report and write `sweep-<stamp>.html` plus `latest.html`."""
    reports_dir.mkdir(parents=True, exist_ok=True)
    report_stamp = stamp or datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    safe_stamp = re.sub(r"[^A-Za-z0-9_.-]+", "-", report_stamp).strip("-") or "report"
    html_text = render_sweep_report(raw_data)

    stamped_path = reports_dir / f"sweep-{safe_stamp}.html"
    latest_path = reports_dir / "latest.html"
    stamped_path.write_text(html_text, encoding="utf-8")
    if not is_skipped or not latest_path.exists():
        latest_path.write_text(html_text, encoding="utf-8")
    return stamped_path, latest_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Render a self-contained UX sweep infographic HTML report from JSON."
    )
    parser.add_argument(
        "--input",
        "-i",
        required=True,
        help="Path to sweep summary JSON file (or '-' for stdin).",
    )
    parser.add_argument(
        "--output",
        "-o",
        required=True,
        help="Path to write rendered HTML report.",
    )
    args = parser.parse_args(argv)

    if args.input == "-":
        raw_text = sys.stdin.read()
    else:
        raw_text = pathlib.Path(args.input).read_text(encoding="utf-8")
    payload = json.loads(raw_text)
    if not isinstance(payload, dict):
        raise SystemExit("Input JSON must be a JSON object")

    rendered = render_sweep_report(payload)
    out_path = pathlib.Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(rendered, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
