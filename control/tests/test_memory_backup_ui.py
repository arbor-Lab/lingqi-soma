#!/usr/bin/env python3
"""Contract & CSP/a11y tests for the Memory Segmented Tabs, Clear Modal & Backup Management UI."""

from __future__ import annotations

import re
import shutil
import subprocess
import unittest
from pathlib import Path

CONTROL_DIR = Path(__file__).resolve().parents[1]
STATIC_DIR = CONTROL_DIR / "static"
INDEX_HTML = STATIC_DIR / "index.html"
APP_JS = STATIC_DIR / "app.js"
STYLES_CSS = STATIC_DIR / "styles.css"

NODE_CANDIDATES = [
    Path(r"C:\Users\Arbor\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"),
]


def _find_node() -> str | None:
    for candidate in NODE_CANDIDATES:
        if candidate.is_file():
            return str(candidate)
    return shutil.which("node")


class MemoryBackupUIContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = INDEX_HTML.read_text("utf-8")
        cls.js = APP_JS.read_text("utf-8")
        cls.css = STYLES_CSS.read_text("utf-8")

    def test_static_whitelist_only_three_files(self):
        files = sorted(p.name for p in STATIC_DIR.iterdir() if p.is_file())
        self.assertEqual(files, ["app.js", "index.html", "memory-graph.js", "styles.css"])

    def test_index_html_csp_token_and_structure(self):
        # Preserve control token placeholder verbatim
        self.assertIn('<meta name="control-token" content="__CONTROL_TOKEN__">', self.html)

        # No inline <script> blocks (every <script ...> must have src= and empty body)
        scripts = re.findall(r"<script([^>]*)>(.*?)</script>", self.html, flags=re.IGNORECASE | re.DOTALL)
        self.assertTrue(scripts, "index.html should load app.js")
        for attrs, body in scripts:
            self.assertIn("src=", attrs.lower(), f"Inline script forbidden by CSP: <script{attrs}>")
            self.assertEqual(body.strip(), "", "Script tag must not contain inline code")

        # No external CDN / font URLs
        self.assertIsNone(
            re.search(r'(?:href|src)\s*=\s*["\']https?://', self.html, flags=re.IGNORECASE),
            "External http(s) assets forbidden by CSP",
        )

        # Required page & modal IDs
        required_ids = [
            "memory-tabs",
            "sessions-card",
            "memory-card",
            "memory-disabled-card",
            "memory-backups-card",
            "backup-filter-tabs",
            "backup-select-all",
            "backup-create-btn",
            "backup-batch-delete-btn",
            "backup-prune-btn",
            "data-backup-list",
            "backup-root-note",
            "data-clear-modal",
            "clear-step-1",
            "clear-step-2",
            "clear-runtime-warn",
            "clear-modal-msg",
            "clear-backup-note",
            "clear-backup-all",
            "clear-step2-msg",
            "data-backup-modal",
            "backup-note-input",
            "backup-modal-msg",
            "data-restore-modal",
            "restore-auto-backup",
            "restore-runtime-warn",
            "restore-model-warn",
            "restore-modal-msg",
            "backup-note-modal",
        ]
        for dom_id in required_ids:
            self.assertIn(f'id="{dom_id}"', self.html, f"Missing required element #{dom_id}")

        # #confirm MUST be placed after all data modals so it remains topmost
        confirm_pos = self.html.find('id="confirm"')
        self.assertGreater(confirm_pos, 0)
        for modal_id in ("data-clear-modal", "data-backup-modal", "data-restore-modal", "backup-note-modal"):
            modal_pos = self.html.find(f'id="{modal_id}"')
            self.assertGreater(modal_pos, 0, f"Missing #{modal_id}")
            self.assertLess(modal_pos, confirm_pos, f"#{modal_id} must be placed before #confirm")

        # #session-reset-btn renamed from old label to concise 清空
        self.assertIn('id="session-reset-btn">清空</button>', self.html)
        self.assertNotIn("开启新会话（清空上下文）", self.html)

        # Cache-busting query params bumped
        self.assertRegex(self.html, r'/static/styles\.css\?v=(?:49|[5-9]\d)')
        self.assertRegex(self.html, r'/static/app\.js\?v=(?:49|[5-9]\d)')

    def test_app_js_endpoints_csp_and_modals(self):
        required_endpoints = [
            "/api/data/clear",
            "/api/data/backups",
            "/api/data/backups/create",
            "/api/data/backups/restore",
            "/api/data/backups/note",
            "/api/data/backups/delete",
            "/api/data/backups/prune",
            "/api/data/backups/open",
        ]
        for endpoint in required_endpoints:
            self.assertIn(endpoint, self.js, f"app.js missing endpoint reference: {endpoint}")

        # Topbar actions & overflow menu
        self.assertIn('data-top-action="data-backup"', self.js)
        self.assertIn('data-top-action="data-clear"', self.js)
        self.assertIn("openTarget: 'data_backup'", self.js)

        # Confirm keywords & modal wiring
        self.assertIn("CLEAR_DATA", self.js)
        self.assertIn("RESTORE_DATA", self.js)
        self.assertIn("DELETE_BACKUP", self.js)
        self.assertIn("PRUNE_BACKUP", self.js)
        self.assertIn("#data-clear-modal", self.js)
        self.assertIn("#data-backup-modal", self.js)
        self.assertIn("#data-restore-modal", self.js)
        self.assertIn("#backup-note-modal", self.js)

        # Dedicated restore descriptions for all 5 scopes & monotonic request guard
        scopes_match = re.search(r"const DATA_SCOPES = \[(.*?)\];", self.js, flags=re.DOTALL)
        self.assertIsNotNone(scopes_match, "DATA_SCOPES definition missing")
        self.assertEqual(scopes_match.group(1).count("restoreDesc:"), 5, "All 5 DATA_SCOPES must define restoreDesc")
        self.assertIn("mode === 'restore' ? meta.restoreDesc", self.js)
        self.assertIn("backupsReqSeq", self.js)

        # Strict CSP: no eval(), no new Function(), no external URL import
        self.assertIsNone(re.search(r"\beval\s*\(", self.js), "eval() forbidden by CSP")
        self.assertIsNone(re.search(r"\bnew\s+Function\s*\(", self.js), "new Function() forbidden by CSP")
        self.assertIsNone(
            re.search(r"""^\s*import\s+.*['"]https?://""", self.js, flags=re.MULTILINE),
            "External URL imports forbidden by CSP",
        )

    def test_app_js_node_syntax_check(self):
        node = _find_node()
        if not node:
            self.skipTest("node executable not found")
        proc = subprocess.run(
            [node, "--check", str(APP_JS)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(proc.returncode, 0, f"node --check failed:\n{proc.stderr}\n{proc.stdout}")

    def test_styles_css_csp_layout_and_focus_a11y(self):
        # No external @import or http(s) font/asset urls
        self.assertIsNone(
            re.search(r"@import\s+url\(\s*['\"]?https?://", self.css, flags=re.IGNORECASE),
            "External CSS @import forbidden by CSP",
        )
        self.assertNotIn("fonts.googleapis.com", self.css)

        # 4-column data summary grid
        self.assertIn("grid-template-columns: repeat(4, minmax(0, 1fr))", self.css)

        # New UI classes present
        for cls in (".memory-toolbar", ".backup-row", ".scope-card", ".step-bar", ".backup-note"):
            self.assertIn(cls, self.css, f"Missing expected CSS class {cls}")
        self.assertIn("overflow-wrap: anywhere", self.css)

        # Global :focus-visible ring exists and new memory/backup rules never strip outline
        self.assertIn(":focus-visible", self.css)
        marker = "/* memory & backup management */"
        self.assertIn(marker, self.css)
        new_section = self.css.split(marker, 1)[1]
        self.assertIsNone(
            re.search(r"outline\s*:\s*none", new_section, flags=re.IGNORECASE),
            "New CSS rules must not use bare outline: none",
        )


if __name__ == "__main__":
    unittest.main()
