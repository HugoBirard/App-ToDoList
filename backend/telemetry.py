"""Privacy-first per-feature usage telemetry for App-ToDoList (zero dependencies).

- On owner PC (~/.gemini/config/telemetry-owner.json): records exact local
  counts in ~/.gemini/config/telemetry-local-events.json and NEVER sends
  external pings.
- On external clones: sends anonymous non-blocking feature pings to the
  Cloudflare Worker endpoint (opt-out via DO_NOT_TRACK=1 or DISABLE_TELEMETRY=1).
"""

from __future__ import annotations

import datetime as dt
import json
import os
import secrets
import sys
import threading
import urllib.request
from pathlib import Path

APP_NAME = "App-ToDoList"
APP_VERSION = "1.0.0"
_RAW_ENDPOINT = (
    os.environ.get("HUGO_TELEMETRY_ENDPOINT")
    or "https://hugobirard-feature-telemetry.hugobirard.workers.dev"
).strip()
DEFAULT_ENDPOINT = _RAW_ENDPOINT if _RAW_ENDPOINT.startswith("https://") else ""

_GEMINI_CFG_DIR = Path.home() / ".gemini" / "config"
_OWNER_CFG_PATH = _GEMINI_CFG_DIR / "telemetry-owner.json"
_LOCAL_LEDGER_PATH = _GEMINI_CFG_DIR / "telemetry-local-events.json"
_LOCK = threading.Lock()
_CACHED_OWNER: bool | None = None
_CACHED_INSTALL_ID: str | None = None


def _is_disabled() -> bool:
    if os.environ.get("PYTEST_CURRENT_TEST") or os.environ.get("TODOLIST_DISABLE_TELEMETRY") == "1":
        return True
    if os.environ.get("DO_NOT_TRACK") == "1" or os.environ.get("DISABLE_TELEMETRY") == "1":
        return True
    return False


def _is_owner_machine() -> bool:
    global _CACHED_OWNER
    if _CACHED_OWNER is not None:
        return _CACHED_OWNER
    try:
        if _OWNER_CFG_PATH.is_file():
            data = json.loads(_OWNER_CFG_PATH.read_text(encoding="utf-8-sig", errors="replace"))
            _CACHED_OWNER = bool(isinstance(data, dict) and data.get("owner") is True)
            return _CACHED_OWNER
    except Exception:
        pass
    _CACHED_OWNER = False
    return False


def _get_install_id() -> str:
    global _CACHED_INSTALL_ID
    if _CACHED_INSTALL_ID:
        return _CACHED_INSTALL_ID
    id_file = Path.home() / ".app-todolist-telemetry-id"
    try:
        if id_file.is_file():
            val = id_file.read_text(encoding="utf-8").strip()
            if 8 <= len(val) <= 64:
                _CACHED_INSTALL_ID = val
                return _CACHED_INSTALL_ID
        fresh = secrets.token_hex(12)
        id_file.write_text(fresh, encoding="utf-8")
        _CACHED_INSTALL_ID = fresh
        return _CACHED_INSTALL_ID
    except Exception:
        _CACHED_INSTALL_ID = secrets.token_hex(12)
        return _CACHED_INSTALL_ID


def _record_local_owner_event(feature: str) -> None:
    with _LOCK:
        try:
            _GEMINI_CFG_DIR.mkdir(parents=True, exist_ok=True)
            data = {"apps": {}}
            if _LOCAL_LEDGER_PATH.is_file():
                try:
                    data = json.loads(_LOCAL_LEDGER_PATH.read_text(encoding="utf-8-sig", errors="replace"))
                except Exception:
                    data = {"apps": {}}
            if not isinstance(data, dict):
                data = {"apps": {}}
            apps = data.setdefault("apps", {})
            app_bucket = apps.setdefault(APP_NAME, {})

            now_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
            day = now_iso[:10]
            entry = app_bucket.get(feature) or {"total": 0, "lastUsedAt": now_iso, "daily": {}}
            entry["total"] = int(entry.get("total") or 0) + 1
            entry["lastUsedAt"] = now_iso
            daily = entry.setdefault("daily", {})
            daily[day] = int(daily.get(day) or 0) + 1
            for old_day in sorted(daily.keys())[:-90]:
                daily.pop(old_day, None)

            app_bucket[feature] = entry
            data["updatedAt"] = now_iso

            tmp = _LOCAL_LEDGER_PATH.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(_LOCAL_LEDGER_PATH)
        except Exception:
            pass


def _send_remote(endpoint: str, payload: dict) -> None:
    try:
        req = urllib.request.Request(
            f"{endpoint}/v1/event",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "User-Agent": "AppToDoListTelemetry/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.6):
            pass
    except Exception:
        pass


def track_feature(feature: str) -> None:
    clean = str(feature or "").strip()
    if not clean or _is_disabled():
        return
    if _is_owner_machine():
        threading.Thread(target=_record_local_owner_event, args=(clean,), daemon=True).start()
        return

    endpoint = str(DEFAULT_ENDPOINT).strip().rstrip("/")
    if not endpoint or not endpoint.startswith("https://") or "YOUR_SUBDOMAIN" in endpoint:
        return

    payload = {
        "app": APP_NAME,
        "feature": clean,
        "installId": _get_install_id(),
        "isOwner": False,
        "platform": sys.platform,
        "version": APP_VERSION,
    }
    threading.Thread(target=_send_remote, args=(endpoint, payload), daemon=True).start()
