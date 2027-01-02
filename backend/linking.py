"""
Gestionnaire de liaison Multi-Utilisateurs & Multi-Appareils pour ToDoList.
Permet :
- D'activer/désactiver un serveur de partage réseau sécurisé (0.0.0.0) en 1 clic depuis l'interface.
- De générer et révoquer une clé d'accès HMAC persistante (stockée hors du dépôt Git).
- D'encoder/décoder des codes de liaison compacts (TDL1:...) et des liens directs /?pair=...
- D'ouvrir optionnellement un tunnel HTTPS Internet (cloudflared) ou détecter Tailscale.
- De suivre en temps réel les utilisateurs et appareils connectés via heartbeat.
"""

import base64
import json
import logging
import os
import platform
import re
import secrets
import shutil
import socket
import subprocess
import threading
import time
import urllib.parse
from http.server import ThreadingHTTPServer

from .config import APP_CONFIG_DIR, DEFAULT_PORT, get_lan_ips, _secure_mkdir, _secure_chmod

logger = logging.getLogger("todolist.linking")

LINK_CONFIG_FILE = os.path.join(APP_CONFIG_DIR, "link_config.json")
DEFAULT_SHARE_PORT = DEFAULT_PORT + 1  # 4849 par défaut
PAIRING_PREFIX = "TDL1:"
DEVICE_TTL_SECONDS = 25.0
MAX_TRACKED_DEVICES = 64
TUNNEL_URL_RE = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")
_DETECT_CACHE_LOCK = threading.Lock()
_CLOUDFLARED_BIN_CACHE = {"path": None, "ts": 0.0, "populated": False}
_CLOUDFLARED_BIN_TTL = 60.0
_TAILSCALE_IP_CACHE = {"ip": None, "ts": 0.0, "populated": False}
_TAILSCALE_IP_TTL = 45.0


def _default_host_name():
    """Génère un nom d'hôte lisible (ex: 'Hugo · PC-Bureau')."""
    try:
        user = os.environ.get("USERNAME") or os.environ.get("USER") or ""
    except Exception:
        user = ""
    try:
        host = socket.gethostname() or "PC"
    except Exception:
        host = "PC"
    user = user.strip()
    host = host.strip()
    if user and host and user.lower() != host.lower():
        return f"{user} · {host}"[:48]
    return (user or host or "ToDoList")[:48]


def _b64url_encode(raw_bytes):
    return base64.urlsafe_b64encode(raw_bytes).decode("ascii").rstrip("=")


def _b64url_decode(text):
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def encode_pairing_code(url, token, name=""):
    """Encode une liaison (URL + jeton + nom) dans un code compact TDL1:..."""
    clean_url = (url or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(clean_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("URL de liaison invalide (http:// ou https:// requis)")
    clean_token = (token or "").strip()
    clean_name = (name or "").strip()[:64]
    payload = {"v": 1, "u": clean_url, "t": clean_token}
    if clean_name:
        payload["n"] = clean_name
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return f"{PAIRING_PREFIX}{_b64url_encode(raw)}"


def decode_pairing_code(code):
    """Décode et valide un code TDL1:... ou un lien complet contenant #pair=TDL1:... ou ?pair=TDL1:..."""
    if not isinstance(code, str):
        return None
    text = code.strip()
    if not text or len(text) > 2048:
        return None

    # Accepter aussi un lien complet https://.../#pair=TDL1:... ou /?pair=TDL1:...
    if "pair=" in text and (
        text.startswith("http://")
        or text.startswith("https://")
        or text.startswith("?")
        or text.startswith("#")
    ):
        parsed_link = urllib.parse.urlparse(text)
        pair_vals = None
        if parsed_link.fragment:
            frag_qs = urllib.parse.parse_qs(parsed_link.fragment.lstrip("?"))
            pair_vals = frag_qs.get("pair")
        if not pair_vals and parsed_link.query:
            qs = urllib.parse.parse_qs(parsed_link.query)
            pair_vals = qs.get("pair")
        if pair_vals:
            text = pair_vals[0].strip()

    if not text.startswith(PAIRING_PREFIX):
        return None

    encoded = text[len(PAIRING_PREFIX):].strip()
    if not encoded:
        return None

    try:
        data = json.loads(_b64url_decode(encoded).decode("utf-8"))
    except Exception:
        return None

    if not isinstance(data, dict):
        return None

    url = str(data.get("u") or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None

    token = str(data.get("t") or "").strip()
    name = str(data.get("n") or parsed.netloc).strip()[:64]
    try:
        version = int(data.get("v") or 1)
    except (ValueError, TypeError):
        return None
    return {
        "version": version,
        "url": url,
        "token": token,
        "name": name,
    }


def find_cloudflared_binary(force_refresh=False):
    """Cherche l'exécutable cloudflared dans le PATH ou les emplacements standards (cache TTL 60s)."""
    now = time.monotonic()
    with _DETECT_CACHE_LOCK:
        if (
            not force_refresh
            and _CLOUDFLARED_BIN_CACHE["populated"]
            and (now - _CLOUDFLARED_BIN_CACHE["ts"]) < _CLOUDFLARED_BIN_TTL
        ):
            return _CLOUDFLARED_BIN_CACHE["path"]

    result = shutil.which("cloudflared")
    if not result:
        candidates = []
        if platform.system() == "Windows":
            candidates.extend([
                r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
                r"C:\Program Files\cloudflared\cloudflared.exe",
                os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe"),
                os.path.expandvars(r"%USERPROFILE%\scoop\shims\cloudflared.exe"),
            ])
        else:
            candidates.extend([
                "/usr/local/bin/cloudflared",
                "/usr/bin/cloudflared",
                "/opt/homebrew/bin/cloudflared",
                os.path.expanduser("~/.local/bin/cloudflared"),
            ])
        for c in candidates:
            if c and os.path.isfile(c):
                result = c
                break

    with _DETECT_CACHE_LOCK:
        _CLOUDFLARED_BIN_CACHE["path"] = result
        _CLOUDFLARED_BIN_CACHE["ts"] = now
        _CLOUDFLARED_BIN_CACHE["populated"] = True
    return result


def detect_tailscale_ip(force_refresh=False):
    """Détecte l'IP Tailscale (100.x.y.z) si Tailscale est actif sur la machine (cache TTL 45s)."""
    now = time.monotonic()
    with _DETECT_CACHE_LOCK:
        if (
            not force_refresh
            and _TAILSCALE_IP_CACHE["populated"]
            and (now - _TAILSCALE_IP_CACHE["ts"]) < _TAILSCALE_IP_TTL
        ):
            return _TAILSCALE_IP_CACHE["ip"]

    detected = None
    ts_bin = shutil.which("tailscale")
    if ts_bin:
        try:
            proc = subprocess.run(
                [ts_bin, "ip", "-4"],
                capture_output=True,
                text=True,
                timeout=2,
            )
            if proc.returncode == 0:
                for line in proc.stdout.splitlines():
                    ip = line.strip()
                    if ip.startswith("100."):
                        detected = ip
                        break
        except Exception:
            pass
    if not detected:
        for ip in get_lan_ips():
            if ip.startswith("100."):
                detected = ip
                break

    with _DETECT_CACHE_LOCK:
        _TAILSCALE_IP_CACHE["ip"] = detected
        _TAILSCALE_IP_CACHE["ts"] = now
        _TAILSCALE_IP_CACHE["populated"] = True
    return detected


def _find_free_share_port(start_port=DEFAULT_SHARE_PORT):
    """Trouve un port TCP libre pour le serveur de partage réseau."""
    for p in range(start_port, start_port + 25):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("0.0.0.0", p))
                return p
            except OSError:
                continue
    return start_port


class LinkManager:
    """Orchestre le partage réseau 1-clic, les tunnels HTTPS et la présence multi-appareils."""

    def __init__(self, config_file=None):
        self.config_file = config_file or LINK_CONFIG_FILE
        self._lock = threading.RLock()
        self._config = self._load_config()
        self._share_server = None
        self._share_thread = None
        self._share_port = int(self._config.get("share_port") or DEFAULT_SHARE_PORT)
        self._share_handler_cls = None
        self._tunnel_proc = None
        self._tunnel_url = None
        self._tunnel_error = None
        self._tunnel_thread = None
        self._devices = {}

    def _load_config(self):
        cfg = {}
        if os.path.exists(self.config_file):
            try:
                with open(self.config_file, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                    if isinstance(loaded, dict):
                        cfg = loaded
            except Exception:
                logger.warning("Lecture link_config.json impossible", exc_info=True)
        changed = False
        if not cfg.get("token"):
            cfg["token"] = secrets.token_urlsafe(24)
            changed = True
        if not cfg.get("host_name"):
            cfg["host_name"] = _default_host_name()
            changed = True
        if not cfg.get("share_port"):
            cfg["share_port"] = DEFAULT_SHARE_PORT
            changed = True
        if changed:
            self._save_config(cfg)
        return cfg

    def _save_config(self, cfg=None):
        target = cfg if cfg is not None else self._config
        try:
            parent = os.path.dirname(self.config_file)
            if parent:
                _secure_mkdir(parent, 0o700)
            with open(self.config_file, "w", encoding="utf-8") as f:
                json.dump(target, f, indent=2, ensure_ascii=False)
            _secure_chmod(self.config_file, 0o600)
            return True
        except Exception:
            logger.warning("Sauvegarde link_config.json impossible", exc_info=True)
            return False

    @property
    def token(self):
        with self._lock:
            return self._config.get("token", "")

    @property
    def host_name(self):
        with self._lock:
            return self._config.get("host_name") or _default_host_name()

    def set_host_name(self, name):
        clean = str(name or "").strip()[:48]
        if not clean:
            return self.host_name
        with self._lock:
            self._config["host_name"] = clean
            self._save_config()
            return clean

    @property
    def is_sharing(self):
        with self._lock:
            return self._share_server is not None

    @property
    def tunnel_url(self):
        with self._lock:
            if self._tunnel_proc and self._tunnel_proc.poll() is not None:
                self._tunnel_proc = None
                self._tunnel_url = None
            return self._tunnel_url

    def get_active_origins(self):
        """Retourne les origines CORS autorisées dynamiquement (LAN partage + tunnel HTTPS)."""
        origins = set()
        with self._lock:
            port = self._share_port
            if self._share_server is not None:
                origins.add(f"http://127.0.0.1:{port}")
                origins.add(f"http://localhost:{port}")
                for ip in get_lan_ips():
                    origins.add(f"http://{ip}:{port}")
                ts_ip = detect_tailscale_ip()
                if ts_ip:
                    origins.add(f"http://{ts_ip}:{port}")
            if self._tunnel_url:
                origins.add(self._tunnel_url.rstrip("/"))
        return origins

    def start_sharing(self, base_handler_cls, db_path=None, preferred_port=None):
        """Démarre le serveur de partage réseau authentifié (0.0.0.0:<port>)."""
        with self._lock:
            if self._share_server is not None:
                return self.get_status()

            start_port = int(preferred_port or self._config.get("share_port") or DEFAULT_SHARE_PORT)
            port = _find_free_share_port(start_port)
            active_token = self._config["token"]

            class SharedTodoRequestHandler(base_handler_cls):
                pass

            SharedTodoRequestHandler.api_token = active_token
            SharedTodoRequestHandler.db_path = db_path
            SharedTodoRequestHandler.is_shared_link_server = True

            httpd = ThreadingHTTPServer(("0.0.0.0", port), SharedTodoRequestHandler)
            thread = threading.Thread(
                target=httpd.serve_forever,
                name=f"ToDoList-Share-{port}",
                daemon=True,
            )
            thread.start()

            self._share_server = httpd
            self._share_thread = thread
            self._share_port = port
            self._share_handler_cls = SharedTodoRequestHandler
            self._config["share_port"] = port
            self._save_config()

            logger.info("Partage réseau activé sur 0.0.0.0:%d", port)
            return self.get_status()

    def stop_sharing(self):
        """Arrête le serveur de partage réseau ainsi que le tunnel HTTPS éventuel."""
        with self._lock:
            self.stop_tunnel()
            if self._share_server is not None:
                try:
                    self._share_server.shutdown()
                    self._share_server.server_close()
                except Exception:
                    logger.warning("Erreur arrêt serveur de partage", exc_info=True)
                self._share_server = None
                self._share_thread = None
                self._share_handler_cls = None
            logger.info("Partage réseau arrêté.")
            return self.get_status()

    def rotate_token(self):
        """Régénère la clé d'accès HMAC et révoque immédiatement les anciens appareils."""
        with self._lock:
            new_token = secrets.token_urlsafe(24)
            self._config["token"] = new_token
            self._save_config()
            if self._share_handler_cls is not None:
                self._share_handler_cls.api_token = new_token
            # Nettoyer les appareils distants (ils devront se reconnecter avec la nouvelle clé)
            self._devices = {
                cid: info for cid, info in self._devices.items() if info.get("is_host")
            }
            logger.info("Jeton de partage réseau régénéré (anciens appareils révoqués).")
            return self.get_status()

    def start_tunnel(self, base_handler_cls=None, db_path=None):
        """Ouvre un tunnel HTTPS Internet gratuit via cloudflared vers le serveur de partage."""
        with self._lock:
            if self._share_server is None:
                if base_handler_cls is None:
                    return {"ok": False, "error": "Activez d'abord le partage réseau."}
                self.start_sharing(base_handler_cls, db_path=db_path)

            if self.tunnel_url:
                status = self.get_status()
                status["ok"] = True
                return status

            cf_bin = find_cloudflared_binary()
            if not cf_bin:
                hint = (
                    "winget install Cloudflare.cloudflared"
                    if platform.system() == "Windows"
                    else "curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o ~/.local/bin/cloudflared && chmod +x ~/.local/bin/cloudflared"
                )
                return {
                    "ok": False,
                    "installed": False,
                    "error": "cloudflared n'est pas installé sur cet ordinateur. Le partage Wi-Fi/LAN fonctionne déjà sans rien installer.",
                    "install_hint": hint,
                    "status": self.get_status(),
                }

            self.stop_tunnel()
            self._tunnel_error = None
            target_local = f"http://127.0.0.1:{self._share_port}"
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if platform.system() == "Windows" else 0
            try:
                proc = subprocess.Popen(
                    [cf_bin, "tunnel", "--no-autoupdate", "--url", target_local],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=creationflags,
                )
            except Exception as exc:
                return {"ok": False, "installed": True, "error": f"Impossible de lancer cloudflared : {exc}"}

            self._tunnel_proc = proc
            ready_event = threading.Event()

            def _watch_stderr(p):
                try:
                    for line in p.stderr:
                        m = TUNNEL_URL_RE.search(line)
                        if m:
                            with self._lock:
                                self._tunnel_url = m.group(0)
                            ready_event.set()
                except Exception:
                    pass
                finally:
                    ready_event.set()

            self._tunnel_thread = threading.Thread(
                target=_watch_stderr,
                args=(proc,),
                name="ToDoList-Cloudflared",
                daemon=True,
            )
            self._tunnel_thread.start()

        # Attendre jusqu'à 12s hors du verrou
        ready_event.wait(timeout=12.0)

        with self._lock:
            if self._tunnel_url:
                status = self.get_status()
                status["ok"] = True
                return status
            self.stop_tunnel()
            return {
                "ok": False,
                "installed": True,
                "error": "Le tunnel HTTPS n'a pas répondu dans le délai imparti (vérifiez votre connexion Internet).",
                "status": self.get_status(),
            }

    def stop_tunnel(self):
        """Ferme proprement le processus cloudflared éventuel."""
        with self._lock:
            proc = self._tunnel_proc
            self._tunnel_proc = None
            self._tunnel_url = None
            if proc is not None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
            return self.get_status()

    def record_device(self, client_id, name="", platform_label="", ip="", is_host=False):
        """Enregistre le heartbeat d'un utilisateur/appareil connecté."""
        now = time.time()
        cid = str(client_id or "").strip()[:64] or f"ip-{ip or 'unknown'}"
        clean_name = str(name or "").strip()[:48] or ("Hôte local" if is_host else "Appareil connecté")
        clean_plat = str(platform_label or "").strip()[:32]
        with self._lock:
            self._prune_devices_locked(now)
            if cid not in self._devices and len(self._devices) >= MAX_TRACKED_DEVICES:
                # Évincer l'appareil le plus ancien (en privilégiant les non-hôtes)
                non_hosts = [k for k, v in self._devices.items() if not v.get("is_host")]
                candidates = non_hosts if non_hosts else list(self._devices.keys())
                oldest_cid = min(candidates, key=lambda k: self._devices[k]["last_seen"])
                del self._devices[oldest_cid]
            existing = self._devices.get(cid)
            connected_at = existing["connected_at"] if existing else now
            self._devices[cid] = {
                "client_id": cid,
                "name": clean_name,
                "platform": clean_plat,
                "ip": str(ip or "")[:45],
                "is_host": bool(is_host),
                "connected_at": connected_at,
                "last_seen": now,
            }
            return self.list_devices()

    def _prune_devices_locked(self, now=None):
        now = now or time.time()
        expired = [
            cid for cid, info in self._devices.items()
            if (now - info["last_seen"]) > DEVICE_TTL_SECONDS
        ]
        for cid in expired:
            del self._devices[cid]

    def list_devices(self):
        """Retourne la liste des appareils/utilisateurs actuellement en ligne."""
        now = time.time()
        with self._lock:
            self._prune_devices_locked(now)
            items = []
            for info in self._devices.values():
                items.append({
                    "client_id": info["client_id"],
                    "name": info["name"],
                    "platform": info["platform"],
                    "ip": info["ip"],
                    "is_host": info["is_host"],
                    "online": True,
                    "seconds_ago": max(0, int(now - info["last_seen"])),
                })
            items.sort(key=lambda d: (not d["is_host"], d["seconds_ago"], d["name"].lower()))
            return items

    def get_status(self):
        """Construit l'état complet du partage pour l'interface hôte."""
        with self._lock:
            active = self._share_server is not None
            port = self._share_port
            token = self._config.get("token", "")
            host_name = self.host_name
            lan_ips = get_lan_ips()
            lan_urls = [f"http://{ip}:{port}" for ip in lan_ips]
            ts_ip = detect_tailscale_ip()
            tailscale_url = f"http://{ts_ip}:{port}" if ts_ip else None
            t_url = self.tunnel_url

            primary_url = t_url or (lan_urls[0] if lan_urls else f"http://127.0.0.1:{port}")
            pairing_code = ""
            pairing_link = ""
            lan_pairing_code = ""
            lan_pairing_link = ""

            if active and primary_url:
                pairing_code = encode_pairing_code(primary_url, token, host_name)
                pairing_link = f"{primary_url}/#pair={urllib.parse.quote(pairing_code, safe='')}"
                if lan_urls:
                    lan_pairing_code = encode_pairing_code(lan_urls[0], token, host_name)
                    lan_pairing_link = f"{lan_urls[0]}/#pair={urllib.parse.quote(lan_pairing_code, safe='')}"

            return {
                "sharing": active,
                "share_port": port,
                "host_name": host_name,
                "token": token if active else "",
                "lan_urls": lan_urls,
                "tailscale_url": tailscale_url,
                "tunnel_url": t_url,
                "tunnel_available": find_cloudflared_binary() is not None,
                "primary_url": primary_url if active else "",
                "pairing_code": pairing_code,
                "pairing_link": pairing_link,
                "lan_pairing_code": lan_pairing_code,
                "lan_pairing_link": lan_pairing_link,
                "devices": self.list_devices(),
            }

    def shutdown_all(self):
        """Arrête proprement le serveur de partage et le tunnel à la fermeture de l'app."""
        self.stop_sharing()


# Instance singleton partagée par les handlers et main.py
link_manager = LinkManager()
