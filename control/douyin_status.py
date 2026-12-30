#!/usr/bin/env python3
"""Douyin connector: data-dir settings and panel status.

The connector itself is a DSH plugin mounted in the companion profile.  This
module only reads/writes ``<data>/douyin.json`` and exposes the state the pet
core reports for the optional ``douyin`` service.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

OPEN_CLI_BASE_URL = "https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli"
OPEN_CLI_INSTALL_PS1_URL = f"{OPEN_CLI_BASE_URL}/install.ps1"
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

DEFAULTS = {
    "enabled": True,
    "recipient": "",
    "pollMs": 4000,
    "autoReply": True,
    "cdpUrl": "",
    "watchMode": "auto",
    "watchFrames": 3,
    "watchMaxSide": 640,
    "imReceive": True,
    "friendUid": "",
    "refreshEveryMs": 45000,
    "visibility": "window",
    "cdpPort": 9555,
    # 专用 Edge 自己的 CDP 端口（投屏监视窗用）。与 cdpPort（接管探测）分开，
    # 避免和桌面应用自身的 CDP 端口撞车导致投屏不可用。
    "edgeCdpPort": 9556,
    # 自主巡航与日配额护栏
    "autonomyEnabled": True,
    "autonomyThoughts": True,
    "autonomyIntervalMin": 30,
    "autonomyRounds": 6,
    "maxDailyShares": 3,
    "maxDailyComments": 3,
    "maxDailyLikes": 15,
    "minActionIntervalSec": 90,
    "useOpenCli": True,
    "openCliBin": "",
}

_OPEN_CLI_LOCK = threading.Lock()
_OPEN_CLI_CACHE: tuple[float, str, dict | None] = (0.0, "", None)


def invalidate_open_cli_cache() -> None:
    global _OPEN_CLI_CACHE
    with _OPEN_CLI_LOCK:
        _OPEN_CLI_CACHE = (0.0, "", None)


def _default_open_cli_bin_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or ""
    if local_app:
        return Path(local_app) / "douyin-open-cli" / "bin"
    return Path.home() / ".local" / "bin"


def _resolve_open_cli_exe(custom_bin: str = "") -> str | None:
    custom = str(custom_bin or "").strip()
    candidates = [custom] if custom else ["douyin-open-cli", "douyin"]
    fallback_paths = []
    if not custom:
        local_app = os.environ.get("LOCALAPPDATA") or ""
        if local_app:
            fallback_paths.append(Path(local_app) / "douyin-open-cli" / "bin" / "douyin-open-cli.exe")
        fallback_paths.append(Path.home() / ".local" / "bin" / "douyin-open-cli.exe")
    for cand in candidates:
        resolved = shutil.which(cand) if cand else None
        if resolved:
            return resolved
        if custom and Path(custom).is_file():
            return custom
    for fp in fallback_paths:
        if fp.is_file():
            return str(fp)
    return None


def _parse_cli_json(raw: bytes | str) -> dict:
    text = (raw.decode("utf-8", errors="replace") if isinstance(raw, (bytes, bytearray)) else str(raw or "")).strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {}
    except ValueError:
        idx = text.find("{")
        if idx >= 0:
            try:
                parsed = json.loads(text[idx:])
                return parsed if isinstance(parsed, dict) else {}
            except ValueError:
                pass
    return {}


def _extract_cli_error(parsed: dict, stderr: bytes | str, fallback: str) -> str:
    err = parsed.get("error")
    if isinstance(err, dict):
        msg = str(err.get("message") or err.get("code") or "").strip()
        if msg:
            return msg[:200]
    elif isinstance(err, str) and err.strip():
        return err.strip()[:200]
    msg = str(parsed.get("message") or "").strip()
    if msg:
        return msg[:200]
    err_txt = (stderr.decode("utf-8", errors="replace") if isinstance(stderr, (bytes, bytearray)) else str(stderr or "")).strip()
    if err_txt:
        return err_txt.splitlines()[-1][:200]
    return fallback


def detect_open_cli(custom_bin: str = "", force: bool = False) -> dict:
    """Fast cached detection of `douyin-open-cli` binary availability, version, and auth state."""
    global _OPEN_CLI_CACHE
    custom = str(custom_bin or "").strip()
    now = time.time()
    if not force:
        with _OPEN_CLI_LOCK:
            ts, cached_bin, cached_val = _OPEN_CLI_CACHE
            if cached_val is not None and cached_bin == custom and now - ts < 30.0:
                return cached_val
    exe = _resolve_open_cli_exe(custom)
    if not exe:
        res = {
            "available": False,
            "authorized": False,
            "needsRefresh": False,
            "authState": "missing_bin",
            "credentialStatus": "missing",
            "expiresAt": "",
            "missingScopes": [],
            "bin": "",
            "version": "",
            "error": "未检测到 douyin-open-cli",
        }
    else:
        ver = ""
        try:
            proc = subprocess.run([exe, "--version"], capture_output=True, timeout=10.0, creationflags=_NO_WINDOW)
            ver = (proc.stdout or proc.stderr or b"").decode("utf-8", errors="replace").strip().splitlines()[0][:60]
        except Exception:
            ver = "installed"
        authorized = False
        needs_refresh = False
        auth_state = "unauthorized"
        cred_status = "unknown"
        expires_at = ""
        missing_scopes: list[str] = []
        auth_err = ""
        try:
            st_proc = subprocess.run([exe, "auth", "status"], capture_output=True, timeout=10.0, creationflags=_NO_WINDOW)
            parsed = _parse_cli_json(st_proc.stdout or b"")
            data = parsed.get("data") if isinstance(parsed.get("data"), dict) else parsed
            if isinstance(data, dict):
                cred_status = str(data.get("credential_status") or ("valid" if data.get("logged_in") else "unknown"))
                expires_at = str(data.get("expires_at") or "")
                raw_missing = data.get("missing_scopes")
                if isinstance(raw_missing, list):
                    missing_scopes = [str(s) for s in raw_missing if s]
                if data.get("logged_in") is True or data.get("loggedIn") or data.get("authorized"):
                    authorized = True
                    auth_state = "authorized"
                elif cred_status == "expired" and not missing_scopes:
                    # Access Token 已过期但本地凭据与权限完整，业务命令会在请求前用 Refresh Token 自动续期
                    authorized = True
                    needs_refresh = True
                    auth_state = "refreshable"
                else:
                    auth_err = "缺少必要权限，请重新扫码授权" if missing_scopes else "未扫码授权（可在参数面板一键扫码）"
            else:
                auth_err = "未扫码授权（可在参数面板一键扫码）"
        except Exception:
            auth_err = "未确认授权状态"
        res = {
            "available": True,
            "authorized": authorized,
            "needsRefresh": needs_refresh,
            "authState": auth_state,
            "credentialStatus": cred_status,
            "expiresAt": expires_at,
            "missingScopes": missing_scopes,
            "bin": exe,
            "version": ver,
            "error": "" if authorized else auth_err,
        }
    with _OPEN_CLI_LOCK:
        _OPEN_CLI_CACHE = (time.time(), custom, res)
    return res


def check_open_cli_update(custom_bin: str = "") -> dict:
    """Check whether a newer version of douyin-open-cli is available."""
    exe = _resolve_open_cli_exe(custom_bin)
    if not exe:
        return {"ok": False, "available": False, "error": "尚未安装 douyin-open-cli"}
    try:
        proc = subprocess.run([exe, "self", "update", "--check"], capture_output=True, timeout=20.0, creationflags=_NO_WINDOW)
        parsed = _parse_cli_json(proc.stdout or b"")
        data = parsed.get("data") if isinstance(parsed.get("data"), dict) else parsed
        if parsed.get("ok") is False:
            return {"ok": False, "available": True, "error": _extract_cli_error(parsed, proc.stderr, "检查更新失败")}
        return {
            "ok": True,
            "available": True,
            "bin": exe,
            "currentVersion": str(data.get("current_version") or data.get("currentVersion") or ""),
            "latestVersion": str(data.get("latest_version") or data.get("latestVersion") or ""),
            "updateAvailable": bool(data.get("update_available") or data.get("updateAvailable")),
        }
    except Exception as exc:
        return {"ok": False, "available": True, "error": f"检查更新失败：{exc}"}


def install_open_cli(layout, custom_bin: str = "", force_update: bool = True) -> dict:
    """Download and install/update douyin-open-cli from the official trusted CDN."""
    if os.name != "nt":
        return {"ok": False, "error": "当前仅支持在 Windows 上通过面板一键安装"}
    target_dir = _default_open_cli_bin_dir()
    custom = str(custom_bin or "").strip()
    if custom and Path(custom).suffix.lower() == ".exe":
        target_dir = Path(custom).parent
    target_dir.mkdir(parents=True, exist_ok=True)
    tmp_script = None
    try:
        req = urllib.request.Request(
            OPEN_CLI_INSTALL_PS1_URL,
            headers={"User-Agent": "CompanionBot-Control/1.0"},
        )
        with urllib.request.urlopen(req, timeout=30.0) as resp:
            script_bytes = resp.read()
        if not script_bytes or len(script_bytes) < 64:
            return {"ok": False, "error": "下载官方安装脚本失败：内容为空"}
        fd, tmp_path = tempfile.mkstemp(prefix="douyin-open-cli-install-", suffix=".ps1")
        os.close(fd)
        tmp_script = Path(tmp_path)
        tmp_script.write_bytes(script_bytes)

        cmd = [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(tmp_script),
            "-BinDir",
            str(target_dir),
        ]
        if force_update:
            cmd.append("-Force")
        proc = subprocess.run(cmd, capture_output=True, timeout=180.0, creationflags=_NO_WINDOW)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or b"").decode("utf-8", errors="replace").strip()
            tail = "\n".join(err.splitlines()[-6:])[:320]
            return {"ok": False, "error": f"安装脚本执行失败：{tail or f'exit {proc.returncode}'}"}
    except (urllib.error.URLError, OSError, subprocess.TimeoutExpired) as exc:
        return {"ok": False, "error": f"安装失败：{exc}"}
    finally:
        if tmp_script and tmp_script.exists():
            try:
                tmp_script.unlink()
            except OSError:
                pass

    installed_exe = target_dir / "douyin-open-cli.exe"
    exe_str = str(installed_exe) if installed_exe.is_file() else (_resolve_open_cli_exe(custom) or "")
    invalidate_open_cli_cache()
    info = detect_open_cli(exe_str, force=True)
    if not info.get("available"):
        return {"ok": False, "error": "安装脚本已退出，但未找到 douyin-open-cli.exe", "openCli": info}
    # Persist resolved binary path into douyin.json so both panel and plugin share the same installation
    try:
        save(layout, {"openCliBin": info["bin"], "useOpenCli": True})
    except Exception:
        pass
    return {
        "ok": True,
        "bin": info["bin"],
        "version": info.get("version") or "",
        "openCli": info,
        "message": f"已安装/更新：{info.get('version') or 'douyin-open-cli'}",
    }


def open_cli_login_begin(custom_bin: str = "", force: bool = False) -> dict:
    """Start or resume non-blocking QR-code login for douyin-open-cli."""
    exe = _resolve_open_cli_exe(custom_bin)
    if not exe:
        return {"ok": False, "error": "尚未安装 douyin-open-cli，请先点击一键安装"}
    args = [exe, "auth", "login", "--begin"]
    if force:
        args.append("--force")
    try:
        proc = subprocess.run(args, capture_output=True, timeout=30.0, creationflags=_NO_WINDOW)
    except Exception as exc:
        return {"ok": False, "error": f"发起扫码登录失败：{exc}"}
    parsed = _parse_cli_json(proc.stdout or b"")
    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    if parsed.get("ok") is False and not data:
        return {"ok": False, "error": _extract_cli_error(parsed, proc.stderr, "发起扫码登录失败")}
    status = str(data.get("status") or "").strip().lower()
    if status == "success" or data.get("logged_in") is True:
        invalidate_open_cli_cache()
        return {"ok": True, "status": "success", "openCli": detect_open_cli(exe, force=True)}
    if status == "pending":
        qr_path = str(data.get("qr_image_path") or "").strip()
        qr_data_url = ""
        if qr_path:
            p = Path(qr_path)
            try:
                if p.is_file() and p.stat().st_size <= 2 * 1024 * 1024:
                    b64 = base64.b64encode(p.read_bytes()).decode("ascii")
                    qr_data_url = f"data:image/png;base64,{b64}"
            except OSError:
                pass
        retry_after = data.get("retry_after_seconds")
        try:
            retry_sec = max(2, min(15, int(retry_after)))
        except (TypeError, ValueError):
            retry_sec = 3
        return {
            "ok": True,
            "status": "pending",
            "qrDataUrl": qr_data_url,
            "expiresAt": str(data.get("expires_at") or ""),
            "retryAfterSeconds": retry_sec,
            "verificationUrl": str(data.get("verification_url") or ""),
        }
    return {"ok": False, "error": _extract_cli_error(parsed, proc.stderr, "未能获取登录二维码")}


def open_cli_login_complete(custom_bin: str = "") -> dict:
    """Check pending QR-code login status once (non-blocking)."""
    exe = _resolve_open_cli_exe(custom_bin)
    if not exe:
        return {"ok": False, "error": "尚未安装 douyin-open-cli"}
    try:
        proc = subprocess.run([exe, "auth", "login", "--complete"], capture_output=True, timeout=30.0, creationflags=_NO_WINDOW)
    except Exception as exc:
        return {"ok": False, "error": f"核对登录状态失败：{exc}"}
    parsed = _parse_cli_json(proc.stdout or b"")
    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    status = str(data.get("status") or "").strip().lower()
    if parsed.get("ok") is True and (status == "success" or data.get("logged_in") is True):
        invalidate_open_cli_cache()
        return {"ok": True, "status": "success", "openCli": detect_open_cli(exe, force=True)}
    if status == "pending":
        retry_after = data.get("retry_after_seconds")
        try:
            retry_sec = max(2, min(15, int(retry_after)))
        except (TypeError, ValueError):
            retry_sec = 3
        return {
            "ok": True,
            "status": "pending",
            "expiresAt": str(data.get("expires_at") or ""),
            "retryAfterSeconds": retry_sec,
        }
    return {"ok": False, "status": status or "failed", "error": _extract_cli_error(parsed, proc.stderr, "扫码尚未完成或已过期")}


def open_cli_logout(custom_bin: str = "") -> dict:
    """Log out local douyin-open-cli credentials."""
    exe = _resolve_open_cli_exe(custom_bin)
    if not exe:
        return {"ok": False, "error": "尚未安装 douyin-open-cli"}
    try:
        proc = subprocess.run([exe, "auth", "logout"], capture_output=True, timeout=15.0, creationflags=_NO_WINDOW)
    except Exception as exc:
        return {"ok": False, "error": f"退出登录失败：{exc}"}
    parsed = _parse_cli_json(proc.stdout or b"")
    if parsed.get("ok") is False:
        return {"ok": False, "error": _extract_cli_error(parsed, proc.stderr, "退出登录失败")}
    invalidate_open_cli_cache()
    return {"ok": True, "openCli": detect_open_cli(exe, force=True)}


def _path(layout) -> Path:
    return layout.data / "douyin.json"


def _read(layout) -> dict:
    try:
        raw = json.loads(_path(layout).read_text("utf-8-sig"))
    except (OSError, ValueError):
        raw = {}
    data = dict(DEFAULTS)
    if isinstance(raw, dict):
        # Preserve connector-only fields (visibility/watchFrames/friendUid...) that the
        # panel form does not edit but the plugin still needs.
        data.update(raw)
    return data


def _mtime(layout) -> int:
    try:
        return int(_path(layout).stat().st_mtime_ns)
    except OSError:
        return 0


def _validate(patch: dict) -> dict:
    if not isinstance(patch, dict):
        raise ValueError("配置必须是对象")
    clean = {}
    if "enabled" in patch:
        if not isinstance(patch["enabled"], bool):
            raise ValueError("enabled 必须是布尔值")
        clean["enabled"] = patch["enabled"]
    if "autoReply" in patch:
        if not isinstance(patch["autoReply"], bool):
            raise ValueError("autoReply 必须是布尔值")
        clean["autoReply"] = patch["autoReply"]
    if "recipient" in patch:
        recipient = str(patch["recipient"] or "").strip()
        if len(recipient) > 80:
            raise ValueError("收件人昵称最多 80 字")
        clean["recipient"] = recipient
    if "pollMs" in patch:
        try:
            poll = int(patch["pollMs"])
        except (TypeError, ValueError):
            raise ValueError("pollMs 必须是整数") from None
        if not 1000 <= poll <= 60000:
            raise ValueError("pollMs 必须在 1000 到 60000 之间")
        clean["pollMs"] = poll
    if "cdpUrl" in patch:
        cdp = str(patch["cdpUrl"] or "").strip()
        if cdp and not (cdp.startswith("http://") or cdp.startswith("https://")):
            raise ValueError("cdpUrl 必须是 http(s) 地址，或留空")
        clean["cdpUrl"] = cdp
    if "watchMode" in patch:
        mode = str(patch["watchMode"] or "").strip()
        if mode == "vision":
            mode = "auto"
        if mode not in ("auto", "off"):
            raise ValueError("watchMode 必须是 auto / off")
        clean["watchMode"] = mode
    for key in ("imReceive", "autoReply", "autonomyEnabled", "autonomyThoughts", "useOpenCli"):
        if key in patch:
            if not isinstance(patch[key], bool):
                raise ValueError(f"{key} 必须是布尔值")
            clean[key] = patch[key]
    if "openCliBin" in patch:
        clean["openCliBin"] = str(patch["openCliBin"] or "").strip()[:260]
    if "friendUid" in patch:
        clean["friendUid"] = str(patch["friendUid"] or "").strip()[:64]
    for key, lo, hi in (
        ("watchFrames", 1, 6),
        ("watchMaxSide", 320, 1280),
        ("refreshEveryMs", 20000, 300000),
        ("autonomyIntervalMin", 5, 360),
        ("autonomyRounds", 2, 12),
        ("maxDailyShares", 0, 20),
        ("maxDailyComments", 0, 20),
        ("maxDailyLikes", 0, 100),
        ("minActionIntervalSec", 10, 600),
    ):
        if key in patch:
            try:
                value = int(patch[key])
            except (TypeError, ValueError):
                raise ValueError(f"{key} 必须是整数") from None
            if not lo <= value <= hi:
                raise ValueError(f"{key} 必须在 {lo} 到 {hi} 之间")
            clean[key] = value
    if "visibility" in patch:
        visibility = str(patch["visibility"] or "").strip()
        if visibility not in ("window", "offscreen", "hidden"):
            raise ValueError("visibility 必须是 window / offscreen / hidden")
        clean["visibility"] = visibility
    if "cdpPort" in patch:
        try:
            port = int(patch["cdpPort"])
        except (TypeError, ValueError):
            raise ValueError("cdpPort 必须是整数") from None
        if not 1024 <= port <= 65535:
            raise ValueError("cdpPort 必须在 1024 到 65535 之间")
        clean["cdpPort"] = port
    if "edgeCdpPort" in patch:
        try:
            port = int(patch["edgeCdpPort"])
        except (TypeError, ValueError):
            raise ValueError("edgeCdpPort 必须是整数") from None
        if not 1024 <= port <= 65535:
            raise ValueError("edgeCdpPort 必须在 1024 到 65535 之间")
        clean["edgeCdpPort"] = port
    return clean


def _plugin_present(layout, config: dict) -> bool:
    try:
        profile = layout.dsh_profile_dir(config)
        package = json.loads((profile / "package.json").read_text("utf-8-sig"))
        bundles = (package.get("dsh") or {}).get("profile", {}).get("bundles") or []
        if "dsh-connector-douyin" in bundles:
            return True
        deps = package.get("dependencies") or {}
        return "dsh-connector-douyin" in deps
    except (OSError, ValueError):
        return (layout.root / "dsh-plugins" / "dsh-connector-douyin").is_dir()


def _log_tail(layout, lines: int = 40) -> str:
    path = layout.path("logs") / "douyin_connector.log"
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            tail = handle.readlines()[-lines:]
        return "".join(tail).strip()
    except OSError:
        return ""


def log_file(layout) -> Path:
    return layout.path("logs") / "douyin_connector.log"


def save(layout, patch: dict, expected_mtime_ns=None) -> dict:
    clean = _validate(patch)
    path = _path(layout)
    current = _mtime(layout)
    if expected_mtime_ns is not None:
        try:
            if abs(int(expected_mtime_ns) - current) > 4096:
                raise RuntimeError("douyin.json 已被外部修改，请刷新后再保存")
        except (TypeError, ValueError):
            pass
    data = _read(layout)
    data.update(clean)
    backup = layout.path("backup") / "control" / f"douyin-{datetime.now():%Y%m%d-%H%M%S-%f}.json"
    if path.exists():
        backup.parent.mkdir(parents=True, exist_ok=True)
        backup.write_bytes(path.read_bytes())
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
    os.replace(tmp, path)
    return {"config": data, "mtimeNs": _mtime(layout), "backup": str(backup) if backup.exists() else ""}


def snapshot(layout, config: dict, pet_health: dict | None = None) -> dict:
    cfg = _read(layout)
    health = ((pet_health or {}).get("douyin") if isinstance(pet_health, dict) else None) or None
    cli = detect_open_cli(cfg.get("openCliBin") or "")
    return {
        "config": cfg,
        "mtimeNs": _mtime(layout),
        "path": str(_path(layout)),
        "pluginPresent": _plugin_present(layout, config),
        "health": health,
        "openCli": cli,
        "logTail": _log_tail(layout),
        "logPath": str(log_file(layout)),
        "defaults": DEFAULTS,
    }


def capability(layout, config: dict, pet_health: dict | None = None) -> dict:
    cfg = _read(layout)
    health = ((pet_health or {}).get("douyin") if isinstance(pet_health, dict) else None) or {}
    autonomy = health.get("autonomy") if isinstance(health.get("autonomy"), dict) else {}
    current_action = health.get("currentAction") if isinstance(health.get("currentAction"), dict) else None
    last_action = health.get("lastAction") if isinstance(health.get("lastAction"), dict) else None
    present = _plugin_present(layout, config)
    ready = bool(health.get("ready"))
    logged_in = bool(health.get("loggedIn"))
    starting = bool(health.get("starting"))
    stopped = health.get("lastError") == "已停止"
    running = bool(health.get("running")) if "running" in health else (ready and not stopped)
    browsing = bool(autonomy.get("running"))
    browsed = int(health.get("browsed") or 0)
    if cfg.get("enabled") is False or stopped:
        tone = "grey"
        value = "已停用"
        detail = "抖音通道已停止" if stopped else "在抖音能力页启用"
    elif not present:
        tone = "grey"
        value = "未安装"
        detail = "profile 未挂载 dsh-connector-douyin"
    elif not health:
        tone = "grey"
        value = "核心离线"
        detail = "启动核心后连接浏览器"
    elif ready:
        tone = "green"
        active_label = str((current_action or {}).get("label") or "").strip()[:12]
        value = "巡航中" if browsing else (active_label or "已就绪")
        detail = f"{health.get('recipient') or cfg.get('recipient') or '未设收件人'} · 收 {health.get('received', 0)} / 发 {health.get('sent', 0)} / 刷 {browsed}"
    elif logged_in:
        tone = "warn"
        value = "连接会话中" if starting else "待连接"
        detail = health.get("lastError") or ("已登录，正在打开会话" if starting else "已登录，会话还没打开")
    elif starting:
        tone = "warn"
        value = "连接中"
        detail = health.get("lastError") or "正在启动浏览器并检查登录态"
    else:
        tone = "warn"
        value = "待登录"
        detail = health.get("lastError") or "浏览器已启动，等待扫码"
    return {
        "configured": bool(cfg.get("recipient")),
        "enabled": cfg.get("enabled") is not False and not stopped,
        "tone": tone,
        "value": value,
        "detail": detail,
        "ready": ready,
        "running": running,
        "starting": starting,
        "browsing": browsing,
        "browsed": browsed,
        "currentAction": current_action,
        "lastAction": last_action,
        "nextRunAt": autonomy.get("nextRunAt"),
        "lastRunAt": autonomy.get("lastRunAt"),
        "loggedIn": logged_in,
        "recipient": cfg.get("recipient") or "",
        "health": health or None,
    }
