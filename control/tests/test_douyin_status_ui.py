import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

CONTROL_DIR = Path(__file__).resolve().parents[1]
if str(CONTROL_DIR) not in sys.path:
    sys.path.insert(0, str(CONTROL_DIR))

import douyin_status  # noqa: E402
from paths import Layout  # noqa: E402


class DouyinStatusAndUITests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.layout = Layout(self.root, {"dataDir": str(self.root / "data")})
        (self.root / "dsh-plugins" / "dsh-connector-douyin").mkdir(parents=True)
        douyin_status.save(self.layout, {"enabled": True, "recipient": "错玉切"})

    def tearDown(self):
        self._tmp.cleanup()

    def test_capability_distinguishes_stopped_starting_and_not_running(self):
        stopped = douyin_status.capability(
            self.layout,
            {},
            {"douyin": {"ready": False, "loggedIn": False, "starting": False, "running": False, "lastError": "已停止"}},
        )
        self.assertEqual(stopped["value"], "已停用")
        self.assertEqual(stopped["tone"], "grey")
        self.assertFalse(stopped["running"])

        connecting = douyin_status.capability(
            self.layout,
            {},
            {"douyin": {"ready": False, "loggedIn": False, "starting": True, "running": False, "lastError": None}},
        )
        self.assertEqual(connecting["value"], "连接中")
        self.assertFalse(connecting["running"])

        opening_conv = douyin_status.capability(
            self.layout,
            {},
            {"douyin": {"ready": False, "loggedIn": True, "starting": True, "running": False, "lastError": None}},
        )
        self.assertEqual(opening_conv["value"], "连接会话中")
        self.assertFalse(opening_conv["running"])

        ready = douyin_status.capability(
            self.layout,
            {},
            {"douyin": {"ready": True, "loggedIn": True, "starting": False, "running": True, "recipient": "错玉切", "browsed": 5}},
        )
        self.assertEqual(ready["value"], "已就绪")
        self.assertEqual(ready["tone"], "green")
        self.assertTrue(ready["running"])
        self.assertIn("刷 5", ready["detail"])

        browsing = douyin_status.capability(
            self.layout,
            {},
            {
                "douyin": {
                    "ready": True,
                    "loggedIn": True,
                    "running": True,
                    "browsed": 6,
                    "autonomy": {"running": True, "nextRunAt": "2026-12-06T10:10:00Z"},
                    "lastAction": {"kind": "watch", "label": "看完一条视频", "at": "2026-12-06T09:40:00Z"},
                }
            },
        )
        self.assertEqual(browsing["value"], "巡航中")
        self.assertTrue(browsing["browsing"])
        self.assertEqual(browsing["lastAction"]["label"], "看完一条视频")

        watching = douyin_status.capability(
            self.layout,
            {},
            {
                "douyin": {
                    "ready": True,
                    "loggedIn": True,
                    "running": True,
                    "currentAction": {"kind": "watch", "label": "抽帧看视频", "startedAt": "2026-12-06T09:40:00Z"},
                }
            },
        )
        self.assertEqual(watching["value"], "抽帧看视频")

    def test_app_js_topbar_never_fakes_running_or_not_logged_in(self):
        app_js = (CONTROL_DIR / "static" / "app.js").read_text("utf-8")
        styles_css = (CONTROL_DIR / "static" / "styles.css").read_text("utf-8")
        # 1. Topbar must check !hasHealth so offline core does not display 待登录
        self.assertIn("!hasHealth ? '核心离线'", app_js)
        # 2. Compact topbar must keep starting/login states without faking ready, with concise switch label
        self.assertIn("starting ? '连接中'", app_js)
        self.assertIn("'待登录'", app_js)
        self.assertIn("masterSwitchHtml('douyin-toggle', '抖音通道'", app_js)
        # 3. loadOverview polling must keep douyin status synced when on #douyin
        self.assertIn("syncDouyinFromOverview", app_js)
        # 4. Desktop embedded Douyin login probe must be wired
        self.assertIn("douyinDesktopLoggedIn", app_js)
        # 5. Autonomous browsing schedule and manual browse busy state must be surfaced
        self.assertIn("nextRunAt", app_js)
        self.assertIn("douyinBrowse", app_js)
        # 6. Compact status pill on topbar and detailed activity inside drawer
        self.assertIn("describeDouyinActivity", app_js)
        self.assertIn("douyin-status-pill", app_js)
        self.assertIn("最近动态", app_js)
        self.assertIn(".douyin-status-pill", styles_css)

    def test_detect_open_cli_uses_generous_timeout(self):
        captured = []

        def fake_run(cmd, **kwargs):
            captured.append(kwargs.get("timeout"))
            res = mock.Mock()
            if "--version" in cmd:
                res.stdout = b"douyin-open-cli version 1.0.12\n"
                res.stderr = b""
            else:
                res.stdout = b'{"ok":true,"data":{"logged_in":true}}'
                res.stderr = b""
            return res

        with mock.patch.object(douyin_status.shutil, "which", return_value="douyin-open-cli.exe"):
            with mock.patch.object(douyin_status.subprocess, "run", side_effect=fake_run):
                info = douyin_status.detect_open_cli("", force=True)
        self.assertTrue(info["available"])
        self.assertTrue(info["authorized"])
        self.assertFalse(info["needsRefresh"])
        self.assertEqual(info["authState"], "authorized")
        self.assertTrue(all(t is not None and t >= 8.0 for t in captured), f"timeouts too low: {captured}")

    def test_detect_open_cli_treats_expired_access_token_without_missing_scopes_as_refreshable(self):
        def fake_run(cmd, **kwargs):
            res = mock.Mock()
            if "--version" in cmd:
                res.stdout = b"douyin-open-cli version 1.0.12\n"
                res.stderr = b""
            else:
                res.stdout = (
                    b'{"ok":true,"data":{"credential_status":"expired","expires_at":"2026-12-06T03:39:50+08:00",'
                    b'"logged_in":false,"missing_scopes":[],"reauthorization_reason":"token_expired"}}'
                )
                res.stderr = b""
            return res

        with mock.patch.object(douyin_status.shutil, "which", return_value="douyin-open-cli.exe"):
            with mock.patch.object(douyin_status.subprocess, "run", side_effect=fake_run):
                info = douyin_status.detect_open_cli("", force=True)
        self.assertTrue(info["available"])
        self.assertTrue(info["authorized"])
        self.assertTrue(info["needsRefresh"])
        self.assertEqual(info["authState"], "refreshable")

    def test_open_cli_login_begin_returns_qr_data_url_and_complete_succeeds(self):
        qr_file = self.root / "qr.png"
        qr_file.write_bytes(b"\x89PNG\r\n\x1a\nfakeqr")

        def fake_run(cmd, **kwargs):
            res = mock.Mock()
            res.stderr = b""
            if "--begin" in cmd:
                res.stdout = (
                    '{"ok":true,"data":{"status":"pending","qr_image_path":'
                    + douyin_status.json.dumps(str(qr_file))
                    + ',"expires_at":"2026-12-07T11:00:00+08:00","retry_after_seconds":4}}'
                ).encode("utf-8")
            elif "--complete" in cmd:
                res.stdout = b'{"ok":true,"data":{"status":"success","logged_in":true}}'
            elif "--version" in cmd:
                res.stdout = b"douyin-open-cli version 1.0.12\n"
            else:
                res.stdout = b'{"ok":true,"data":{"logged_in":true}}'
            return res

        with mock.patch.object(douyin_status.shutil, "which", return_value="douyin-open-cli.exe"):
            with mock.patch.object(douyin_status.subprocess, "run", side_effect=fake_run):
                begin = douyin_status.open_cli_login_begin("", force=True)
                self.assertTrue(begin["ok"])
                self.assertEqual(begin["status"], "pending")
                self.assertTrue(begin["qrDataUrl"].startswith("data:image/png;base64,"))
                self.assertEqual(begin["retryAfterSeconds"], 4)

                comp = douyin_status.open_cli_login_complete("")
                self.assertTrue(comp["ok"])
                self.assertEqual(comp["status"], "success")
                self.assertTrue(comp["openCli"]["authorized"])

    def test_open_cli_ui_elements_present(self):
        html = (CONTROL_DIR / "static" / "index.html").read_text("utf-8")
        app_js = (CONTROL_DIR / "static" / "app.js").read_text("utf-8")
        for marker in ("douyin-cli-install-btn", "douyin-cli-login-btn", "douyin-cli-qr-box", "douyin-cli-qr-img"):
            self.assertIn(marker, html)
            self.assertIn(marker, app_js)
        self.assertIn("/api/douyin/open-cli/install", app_js)
        self.assertIn("/api/douyin/open-cli/login/begin", app_js)
        self.assertIn("/api/douyin/open-cli/login/complete", app_js)


if __name__ == "__main__":
    unittest.main()
