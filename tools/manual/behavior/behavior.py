"""Behaviour baseline of the companion host, run against fakes.

Why this exists: QQ, the voice engine and the game cannot be driven by an automated
test, so before and after every refactor step the same scripted conversation is
played against the real host and what leaves the host is compared:

  * what is sent to OneBot (the real message payloads, voice and reply segments),
  * every model request (system prompt, roles, tool names),
  * the HTTP surface of the channel (health, state, game, debug endpoints),
  * the plugin's own log lines and the relationship state files.

Nothing private is read. The data dir is a temp dir with a synthetic persona and
fake QQ numbers; the model endpoint, OneBot and the voice synth are local fakes.
Volatile values (timestamps, session ids, the temp path) are masked before recording.

usage:
  behavior.py                 record tests/behavior/baseline.json
  behavior.py --check         run again and compare with baseline.json (exit 1 on differences)
  behavior.py --keep          keep the temp data dir for inspection
  behavior.py --only NAME     run one part only: main | progress | idle
"""
import difflib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
BASELINE = HERE / "baseline.json"
REAL_DATA = Path(os.environ["APPDATA"]) / "CompanionBot"
DSH_HOME = Path.home() / ".dsh"
KEY = "sk-placeholder-not-a-real-key"

GUI, CHANNEL = 1121, 6711          # the real ones are 1120 / 6710
ONEBOT, TTS, API = 3310, 8091, 8791  # fixed ports keep the recorded payloads stable
MASTER, BOT, STRANGER, GROUP = "10001", "20002", "30003", "40004"

PERSONA_1 = "你是测试角色「小测」。回复很短，一两句话，不调用工具。"
PERSONA_2 = "你是测试角色「小测」（第二版人设）。回复很短，只说一句话。"
LONG_REPLY = (
    "今天天气不错，我去河边钓了一会儿鱼，钓到了两条鲈鱼，还有一条很大的鲤鱼！\n"
    "晚上打算去矿洞转转，你要不要一起来？我打算先去把入口的石头敲开。"
)
SHORT_REPLY = "今天也在呢。"

sys.path.insert(0, str(ROOT / "control"))
import model_config as mc  # noqa: E402
import paths as cb_paths  # noqa: E402


# ---------- recording helpers ----------

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


def mask_text(text, paths=()):
    for raw, tag in paths:
        slash = raw.replace("\\", "/")
        for form in (slash, slash.replace("/", "\\"), "file:///" + slash.lstrip("/")):
            if form:
                text = text.replace(form, tag)
    text = UUID_RE.sub("<uuid>", text)
    text = re.sub(r"\d{4}/\d{1,2}/\d{1,2} \d{1,2}:\d{2}:\d{2}", "<ts>", text)
    text = re.sub(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z", "<iso>", text)
    text = re.sub(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", "<ts>", text)
    text = re.sub(r"\d{4}-\d{2}-\d{2}", "<date>", text)
    text = re.sub(r"（\d+ 小时前）", "（<h> 小时前）", text)
    text = re.sub(r"\d{7,}", "<n>", text)  # QQ numbers, message ids
    return text


class Masker:
    def __init__(self):
        self.paths = []

    def __call__(self, value):
        if isinstance(value, dict):
            return {k: self(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self(v) for v in value]
        if isinstance(value, str):
            return mask_text(value, self.paths)
        if isinstance(value, int) and not isinstance(value, bool) and abs(value) >= 10 ** 7:
            return "<n>"  # epoch milliseconds and other long numeric ids
        return value


mask = Masker()


# ---------- fakes ----------

def content_text(content):
    if isinstance(content, str):
        return content
    return "".join(str(part.get("text") or "") for part in (content or []) if isinstance(part, dict))


def sse(res, chunks):
    res.send_response(200)
    res.send_header("Content-Type", "text/event-stream")
    res.end_headers()
    for chunk in chunks:
        res.wfile.write(b"data: " + json.dumps(chunk, ensure_ascii=False).encode() + b"\n\n")
        res.wfile.flush()
    res.wfile.write(b"data: [DONE]\n\n")
    res.wfile.flush()


def answer_for(messages):
    """Scripted model: the last user message decides what comes back."""
    last = next((content_text(m.get("content")) for m in reversed(messages) if m.get("role") == "user"), "")
    has_tool_result = any(m.get("role") == "tool" for m in messages)
    if "夸" in last and not has_tool_result:
        return "tool", "affection_adjust", {"delta": 5, "reason": "他记得我说过的话"}
    if "哄" in last and not has_tool_result:
        return "tool", "affection_forgive", {"reason": "他道歉了"}
    if "工具" in last and not has_tool_result:
        return "tool", "affection_get", {}
    if "长文" in last:
        return "text", LONG_REPLY, None
    return "text", SHORT_REPLY, None


class FakeApi:
    """Answers both the Chat Completions and the Messages protocol, with tool calls."""

    def __init__(self):
        self.requests = []
        api = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                api.requests.append(api.summary("GET", self.path, None, ""))
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"object":"list","data":[{"id":"fake-model"}]}')

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                auth = self.headers.get("Authorization") or self.headers.get("x-api-key") or ""
                api.requests.append(api.summary("POST", self.path, body, auth))
                if auth not in (f"Bearer {KEY}", KEY):
                    self.json_reply(401, {"error": {"message": "Invalid API key"}})
                    return
                if self.path.rstrip("/").endswith("/messages"):
                    self.messages(body)
                    return
                self.completions(body)

            def json_reply(self, status, payload):
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(payload, ensure_ascii=False).encode())

            def completions(self, body):
                model = body.get("model")
                messages = body.get("messages") or []
                if not body.get("stream"):
                    self.json_reply(200, {"id": "chatcmpl-fake", "object": "chat.completion", "model": model,
                                          "choices": [{"index": 0, "message": {"role": "assistant", "content": SHORT_REPLY},
                                                       "finish_reason": "stop"}]})
                    return
                base = {"id": "chatcmpl-fake", "object": "chat.completion.chunk", "created": 1, "model": model}
                if not messages:
                    chunks = [{**base, "choices": [{"index": 0, "delta": {"content": SHORT_REPLY}, "finish_reason": None}]}]
                elif "Create a concise title" in content_text(messages[0].get("content")):
                    chunks = [
                        {**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": "测试标题"}, "finish_reason": None}]},
                        {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
                    ]
                else:
                    kind, a, b = answer_for(messages)
                    if kind == "tool":
                        chunks = [
                            {**base, "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]},
                            {**base, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": 0, "id": "call_fake_1", "type": "function",
                                                                                         "function": {"name": a, "arguments": json.dumps(b, ensure_ascii=False)}}]},
                                                 "finish_reason": None}]},
                            {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]},
                        ]
                    else:
                        text = a
                        pieces = [text[i:i + 12] for i in range(0, len(text), 12)]
                        chunks = [{**base, "choices": [{"index": 0, "delta": {"content": p}, "finish_reason": None}]} for p in pieces]
                        chunks.append({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
                sse(self, chunks)

            def messages(self, body):
                model = body.get("model")
                if not body.get("stream"):
                    self.json_reply(200, {"id": "msg_fake", "type": "message", "role": "assistant", "model": model,
                                          "content": [{"type": "text", "text": SHORT_REPLY}], "stop_reason": "end_turn"})
                    return
                events = [
                    ("message_start", {"type": "message_start", "message": {"id": "msg_fake", "type": "message", "role": "assistant", "model": model,
                                                                            "content": [], "stop_reason": None, "stop_sequence": None,
                                                                            "usage": {"input_tokens": 5, "output_tokens": 1}}}),
                    ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
                    ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": SHORT_REPLY}}),
                    ("content_block_stop", {"type": "content_block_stop", "index": 0}),
                    ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 3}}),
                    ("message_stop", {"type": "message_stop"}),
                ]
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                for name, data in events:
                    self.wfile.write(f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode())
                    self.wfile.flush()

        self.server = ThreadingHTTPServer(("127.0.0.1", API), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def summary(self, method, path, body, auth):
        item = {"method": method, "path": path, "auth": bool(auth)}
        if not isinstance(body, dict):
            return item
        messages = body.get("messages") or []
        system = next((m for m in messages if isinstance(m, dict) and m.get("role") == "system"), None)
        system_text = content_text(system.get("content")) if system else ""
        kind = "chat"
        if not body.get("tools"):
            kind = "title" if "Create a concise title" in system_text else "no-tools"
        item.update({
            "kind": kind,
            "model": body.get("model"),
            "stream": bool(body.get("stream")),
            "roles": [str(m.get("role")) for m in messages if isinstance(m, dict)],
            "tools": sorted(str(t.get("function", t).get("name")) for t in (body.get("tools") or []) if isinstance(t, dict)),
            "system": [ln for ln in system_text.split("\n") if ln.strip()],
            "user": [content_text(m.get("content")) for m in messages if isinstance(m, dict) and m.get("role") == "user"][-1:],
        })
        return item


class Recorder:
    """A sink that records whatever is POSTed to it; what it answers comes from `reply`."""

    def __init__(self, port, reply):
        """`reply(body)` returns the JSON the caller gets back; it is also what is recorded."""
        self.items = []
        self.reply = reply
        rec = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                answer = rec.reply(body)
                rec.items.append({"path": self.path, "auth": self.headers.get("authorization") or "", "request": body, "response": answer})
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(answer, ensure_ascii=False).encode())

        self.server = ThreadingHTTPServer(("127.0.0.1", port), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


# ---------- host plumbing ----------

def call(path, method="GET", body=None, timeout=10):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"http://127.0.0.1:{CHANNEL}{path}", data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]
    except (urllib.error.URLError, OSError, ValueError) as e:
        return 0, str(e)


def next_message_id():
    """Increasing ids: a millisecond stamp alone repeats when events are posted back to back."""
    global _seq
    _seq += 1
    return _seq


_seq = int(time.time() * 1000) % 10 ** 9


def listening(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def stop_host():
    out = subprocess.run(["powershell.exe", "-NoProfile", "-Command",
                          f"(Get-NetTCPConnection -State Listen -LocalPort {CHANNEL} -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique"],
                         capture_output=True).stdout.decode(errors="replace").split()
    for pid in {x for x in out if x.isdigit()}:
        subprocess.run(["taskkill", "/PID", pid, "/T", "/F"], capture_output=True)
    for _ in range(30):
        if not listening(CHANNEL) and not listening(GUI):
            return
        time.sleep(1)
    print("WARNING: a test port is still listening")


class Run:
    def __init__(self, data, game, api, onebot, tts):
        self.data, self.game = data, game
        self.api, self.onebot, self.tts = api, onebot, tts
        self.trace = []

    # -- low level --
    def start(self):
        env = dict(os.environ, COMPANIONBOT_DATA=str(self.data), COMPANIONBOT_ROOT=str(ROOT))
        env.pop("COMPANIONBOT_CONFIG", None)
        env.pop("PET_VOICE_CHANCE", None)
        # No pipes: the host inherits them, so the pipe would never close. Its output
        # goes to files in the data dir anyway.
        with open(self.data / "start_pet.out.log", "wb") as sink:
            subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "start_pet.ps1"),
                            "-NoBreeze", "-NoSpeaker", "-GuiPort", str(GUI), "-ChannelPort", str(CHANNEL)],
                           env=env, stdout=sink, stderr=subprocess.STDOUT, timeout=240)
        for _ in range(120):
            code, body = call("/health", timeout=3)
            if code == 200 and isinstance(body, dict) and body.get("ok"):
                self.log_mark = len(self.pet_log())
                return body
            time.sleep(1)
        raise SystemExit("host did not come up:\n" + "\n".join((self.data / "start_pet.out.log").read_text("utf-8", errors="replace").splitlines()[-15:]))

    def pet_log(self):
        p = self.data / "logs" / "pet_qq.log"
        return p.read_text("utf-8", errors="replace").splitlines() if p.exists() else []

    def http(self, path, method="GET", body=None):
        code, payload = call(path, method, body)
        return {"code": code, "body": payload}

    def post_event(self, uid, text, kind="private", *, message_id=None, at_self=False, card="tester"):
        message = [{"type": "text", "data": {"text": text}}]
        if at_self:
            message = [{"type": "at", "data": {"qq": BOT}}] + message
        event = {"post_type": "message", "message_type": kind, "user_id": int(uid), "self_id": int(BOT),
                 "message_id": message_id if message_id is not None else next_message_id(), "message": message,
                 "sender": {"nickname": card}}
        if kind == "group":
            event["group_id"] = int(GROUP)
        return self.http("/event", "POST", event)

    def quiet_for(self, r0, s0, seconds=3.0, limit=90):
        """Wait until no new model request and no new outgoing message for `seconds`."""
        last = time.time()
        seen = (len(self.api.requests), len(self.onebot.items))
        start = time.time()
        while time.time() - start < limit:
            now = (len(self.api.requests), len(self.onebot.items))
            if now != seen:
                seen, last_change = now, time.time()
            elif time.time() - last >= seconds:
                return
            time.sleep(0.25)

    def settle(self, step, r0, s0, wait_marker=None, seconds=3.0, limit=90):
        if wait_marker:
            start = time.time()
            while time.time() - start < limit and not any(wait_marker in (r.get("user") or [""])[-1] for r in self.api.requests[r0:]):
                time.sleep(0.25)
        self.quiet_for(r0, s0, seconds, limit)

    # -- steps --
    def begin(self, name):
        step = {"step": name}
        self.trace.append(step)
        self.marks = (len(self.api.requests), len(self.onebot.items), len(self.tts.items))
        return step, self.marks[0], self.marks[1]

    def collect(self, step):
        r0, s0, t0 = self.marks
        step["requests"], step["sent"] = self.api.requests[r0:], self.onebot.items[s0:]
        step["synth"] = [x["response"] for x in self.tts.items[t0:]]

    def boot(self, name="boot"):
        step, r0, s0 = self.begin(name)
        step["health"] = self.start()
        step["ensure"] = self.http("/debug/ensure", "POST", {})
        step["state"] = self.http("/state")
        step["game"] = self.http("/game")
        self.quiet_for(r0, s0, 3.0, 30)
        self.collect(step)
        step["log"] = self.pet_log()[self.log_mark:]
        return step

    def say(self, name, marker, text, uid=MASTER, **kw):
        step, r0, s0 = self.begin(name)
        step["event"] = self.post_event(uid, text, **kw)
        self.settle(step, r0, s0, wait_marker=marker)
        self.collect(step)
        step["health"] = self.http("/health")["body"]
        step["log"] = self.pet_log()[self.log_mark:]
        self.log_mark = len(self.pet_log())
        return step

    def ignored(self, name, text, uid=MASTER, **kw):
        step, r0, s0 = self.begin(name)
        step["event"] = self.post_event(uid, text, **kw)
        self.quiet_for(r0, s0, 4.0, 30)
        self.collect(step)
        step["log"] = self.pet_log()[self.log_mark:]
        self.log_mark = len(self.pet_log())
        return step

    def control(self, name, path, body=None, method="POST"):
        step, r0, s0 = self.begin(name)
        step["response"] = self.http(path, method, body)
        self.quiet_for(r0, s0, 2.0, 20)
        self.collect(step)
        step["log"] = self.pet_log()[self.log_mark:]
        self.log_mark = len(self.pet_log())
        return step

    def game_step(self, name, state, marker, seconds=3.0):
        step, r0, s0 = self.begin(name)
        path = self.game / "Mods" / "StardewMCPBridge" / "bridge_data.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        if state is None:
            path.unlink(missing_ok=True)
        else:
            path.write_text(json.dumps(state, ensure_ascii=False), "utf-8")
        step["game"] = self.http("/game")
        # The watcher polls every 5 s; an event that triggers no turn would otherwise cost the full limit.
        self.settle(step, r0, s0, wait_marker=marker, seconds=seconds, limit=14)
        self.collect(step)
        step["health"] = self.http("/health")["body"]
        step["log"] = self.pet_log()[self.log_mark:]
        self.log_mark = len(self.pet_log())
        return step

    def finish(self, name="final"):
        step, r0, s0 = self.begin(name)
        step["health"] = self.http("/health")
        step["state"] = self.http("/state")
        step["messages"] = self.http("/debug/messages")
        step["files"] = {}
        for rel in ("pet/pet-state.json", "pet/affection.json", "pet/session-model.json"):
            p = self.data / rel
            step["files"][rel] = json.loads(p.read_text("utf-8")) if p.exists() else None
        self.collect(step)
        step["log"] = self.pet_log()[self.log_mark:]
        return step

    def masked(self):
        return mask(self.trace)


# ---------- scenario parts ----------

def game_state(day=3, health=80, stamina=90, farmhands=0):
    return {
        "season": "spring", "day": day, "time": 930, "weather": "晴", "location": "Farm",
        "player": {"name": "测试农场主", "money": 120, "health": 100, "stamina": 270},
        "multiplayer": {"farmhands": farmhands},
        "companions": [{"name": "小测", "location": "Farm", "tile": {"x": 10, "y": 10}, "health": health, "maxHealth": 100, "stamina": stamina}],
        "inventory": [{"name": "防风草", "stack": 5}],
        "lastResult": {"action": "water_all", "success": True},
    }


VOICE_KEYS = {
    "voice_chance", "voice_enabled", "voice_id", "tts_synth", "voice_max_chars",
    "voice_hint", "voice_cfg_scale", "suppress_voice_on_process", "voice_min_level",
}


def set_companion(data, **changes):
    """Edit the file that owns each key, the way the panel does."""
    for key, value in changes.items():
        name = "voice.json" if key in VOICE_KEYS else "qq.json"
        path = data / name
        cfg = json.loads(path.read_text("utf-8")) if path.exists() else {}
        cfg[key] = value
        path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), "utf-8")


def part_main(run):
    run.boot()
    first = next_message_id()
    run.say("private", "m1", "m1 在吗", message_id=first)
    run.ignored("duplicate", "m1 在吗", message_id=first)  # the same event delivered twice
    step, r0, s0 = run.begin("burst")
    step["events"] = [run.post_event(MASTER, "m2a 刚回来"), run.post_event(MASTER, "m2b 今天有点累"),
                      run.post_event(MASTER, "m2c 长文说说你的事")]
    run.settle(step, r0, s0, wait_marker="m2c")
    run.collect(step)
    step["log"] = run.pet_log()[run.log_mark:]
    run.log_mark = len(run.pet_log())
    run.ignored("stranger_silent", "m3 陌生人", uid=STRANGER)
    set_companion(run.data, silent_strangers=False)  # the panel edits the file, then asks for a reload
    run.control("allow_strangers", "/reload-config")
    run.say("stranger_reply", "m4", "m4 你好呀", uid=STRANGER)
    run.ignored("group_unaddressed", "m5 大家好", kind="group")
    run.say("group_at", "m6", "m6 群里叫我", kind="group", at_self=True)
    run.say("tool_get", "m7", "m7 用工具查一下")
    run.say("long", "m8", "m8 来个长文")
    set_companion(run.data, voice_chance=0.0)
    run.control("voice_off", "/reload-config")
    run.say("text_only", "m9", "m9 说句话")
    (run.data / "persona.txt").write_text(PERSONA_2, "utf-8")
    run.control("reload_persona", "/reload-persona")
    run.say("after_persona", "m10", "m10 人设换了没")
    run.game_step("game_on", game_state(), "游戏开了")
    run.game_step("friend_joined", game_state(farmhands=1), "有人进农场")
    run.game_step("new_day", game_state(day=4, farmhands=1), "新的一天")
    run.game_step("low_hp", game_state(day=4, health=30, farmhands=1), "血只剩")
    run.game_step("late_night", game_state(day=4, health=30, farmhands=1) | {"time": 2500}, "回 FarmHouse")
    run.game_step("game_off", None, "游戏刚关掉")
    run.finish()


def part_progress(run):
    """The turn counter sits one short of a level; the model then adjusts and is forgiven."""
    run.boot()
    run.say("level_turn", "m1", "m1 升档")
    run.say("praise", "m2", "m2 夸你")
    run.say("make_up", "m3", "m3 哄你")
    run.finish()


def part_idle(run):
    run.boot()
    run.finish()


PARTS = {"main": part_main, "progress": part_progress, "idle": part_idle}


# ---------- environment ----------

def prepare(tag):
    data = Path(os.environ["TEMP"]) / f"cb-behavior-{tag}-{int(time.time())}"
    game = data / "game"
    (data / "pet").mkdir(parents=True)
    cfg = json.loads((REAL_DATA / "config.json").read_text("utf-8-sig"))
    cfg["ports"]["pet"], cfg["ports"]["petGui"] = CHANNEL, GUI
    cfg["gameDir"] = str(game)
    cfg["stopServicesOnExit"] = False
    (data / "config.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2), "utf-8")
    (data / "persona.txt").write_text(PERSONA_1, "utf-8")
    # Synthetic relationship wording: proves the words come from the data dir, not the plugin.
    (data / "pet" / "relationship-profile.json").write_text(json.dumps({
        "levelName": {"2": "合成档名"},
        "address": {"2": "合成称呼"},
        "guide": {"2": "合成指引：说话短一点。"},
    }, ensure_ascii=False), "utf-8")
    # The settings live in three files now, one per owner: the channel and the voice
    # policy. Writing them separately is the normal path; the old single file is only
    # a fallback for machines that have not been split yet.
    (data / "qq.json").write_text(json.dumps({
        "master_uins": [MASTER], "bot_uins": [BOT], "dry_run": False, "silent_strangers": True,
        "onebot_api": f"http://127.0.0.1:{ONEBOT}", "quote_reply": True, "line_gap_sec": 0,
    }, ensure_ascii=False), "utf-8")
    (data / "voice.json").write_text(json.dumps({
        "voice_chance": 1.0, "voice_id": "test-voice", "tts_synth": f"http://127.0.0.1:{TTS}/synth",
    }, ensure_ascii=False), "utf-8")
    layout = cb_paths.Layout(ROOT, {}, data=data)
    mc.save(layout, mc.validate({"kind": "openai-compatible", "model": "fake-model",
                                 "baseUrl": f"http://127.0.0.1:{API}/v1"}), new_key=KEY)
    return data, game


def seed_progress(data):
    state = json.loads((data / "pet" / "pet-state.json").read_text("utf-8"))
    state.update({"level": 2, "turnsAtLevel": 299, "experiences": 1})
    (data / "pet" / "pet-state.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), "utf-8")


def seed_idle(data):
    ago = time.time() - 20 * 86400
    iso = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(ago))
    state = json.loads((data / "pet" / "pet-state.json").read_text("utf-8"))
    state.update({"lastInteraction": int(ago * 1000), "level": 2})  # only a level above 1 can drop
    (data / "pet" / "pet-state.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), "utf-8")
    path = data / "pet" / "affection.json"
    if path.exists():  # written by the affection plugin at the previous start
        aff = json.loads(path.read_text("utf-8"))
        aff["lastInteraction"] = iso
        path.write_text(json.dumps(aff, ensure_ascii=False, indent=2), "utf-8")


def remove_dsh_traces(data):
    key = cb_paths.workspace_dir_name(data / "workspace")
    for p in [DSH_HOME / "sessions" / key, DSH_HOME / "fish-memory" / f"ws_{key}.json", DSH_HOME / "fish-memory" / f"ws_{key}.json.bak"]:
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            p.unlink()
    cache = DSH_HOME / "storages" / "session_projcache" / "sessions"
    cwd = str(data / "workspace").replace("\\", "/").lower()
    if cache.is_dir():
        for f in cache.glob("*.json"):
            try:
                if str(json.loads(f.read_text("utf-8"))["record"]["identity"]["cwd"]).replace("\\", "/").lower() == cwd:
                    f.unlink()
            except Exception:
                pass


def dumps(trace):
    return json.dumps(trace, ensure_ascii=False, indent=1, sort_keys=True).splitlines()


def main(argv):
    check = "--check" in argv
    keep = "--keep" in argv
    only = argv[argv.index("--only") + 1] if "--only" in argv else None
    for port in (3000, ONEBOT, TTS, API, CHANNEL, GUI):
        if listening(port):
            raise SystemExit(f"port {port} is already in use; nothing was started")
    mask.paths = []
    api, onebot = FakeApi(), None
    data = game = None

    def tts_body(body):
        target = data / "voice_out" / "test.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"RIFF")
        return {"text": body.get("text"), "voice": body.get("voice"), "has_instructions": "instructions" in body,
                "cfg_scale": body.get("cfg_scale"), "path": str(target)}

    onebot = Recorder(ONEBOT, lambda body: {"status": "ok", "retcode": 0, "data": {"message_id": 1}})
    tts = Recorder(TTS, tts_body)
    results = {}
    try:
        for name in ("main", "progress", "idle"):
            if only and name != only:
                continue
            data, game = prepare(name)
            mask.paths = [(str(data), "<data>"), (str(game), "<game>")]
            if name == "progress":
                # one plain run first, so the state files exist to edit
                run = Run(data, game, api, onebot, tts)
                run.boot("seed")
                run.finish("seed_final")
                stop_host()
                seed_progress(data)
                api.requests.clear()
                onebot.items.clear()
                tts.items.clear()
            elif name == "idle":
                run = Run(data, game, api, onebot, tts)
                run.boot("seed")
                run.finish("seed_final")
                stop_host()
                seed_idle(data)
                api.requests.clear()
                onebot.items.clear()
                tts.items.clear()
            run = Run(data, game, api, onebot, tts)
            api.requests.clear()
            onebot.items.clear()
            tts.items.clear()
            try:
                PARTS[name](run)
            finally:
                stop_host()
            results[name] = run.masked()
    finally:
        for server in (api.server, onebot.server, tts.server):
            server.shutdown()
        if data is not None and not keep:
            # every part has its own dir; they share the prefix and sit in TEMP
            for p in Path(os.environ["TEMP"]).glob("cb-behavior-*"):
                remove_dsh_traces(p)
                shutil.rmtree(p, ignore_errors=True)

    if check:
        old = json.loads(BASELINE.read_text("utf-8"))
        bad = 0
        for name, new in results.items():
            if name not in old:
                print(f"[{name}] not in baseline")
                continue
            diff = list(difflib.unified_diff(dumps(old[name]), dumps(new), "baseline", "now", lineterm="", n=1))
            if diff:
                bad += 1
                print(f"[{name}] DIFFERS ({len(diff)} diff lines)")
                print("\n".join(diff[:160]))
            else:
                print(f"[{name}] same as baseline ({len(new)} steps)")
        BASELINE.with_suffix(".last.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), "utf-8")
        return 1 if bad else 0
    # Recording one part on its own must not throw away the others.
    merged = json.loads(BASELINE.read_text("utf-8")) if BASELINE.exists() else {}
    merged.update(results)
    BASELINE.write_text(json.dumps(merged, ensure_ascii=False, indent=1), "utf-8")
    for name, trace in results.items():
        print(f"[{name}] {len(trace)} steps recorded")
    print("baseline written:", BASELINE)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
