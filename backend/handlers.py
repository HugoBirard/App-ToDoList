"""
Gestionnaire HTTP et répartiteur d'API REST.
Lie les requêtes HTTP entrantes aux méthodes du TodoService de façon robuste et sécurisée.
"""

import base64
import hmac
import importlib
import ipaddress
import json
import logging
import os
import subprocess
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler
from .config import STATIC_DIR, DEFAULT_PORT, get_lan_ips, get_extra_allowed_origins
from .services import TodoService
from .discord import send_test_message
from .updater import check_for_updates, apply_update
from .linking import link_manager, decode_pairing_code
from .telemetry import track_feature

logger = logging.getLogger("todolist.http")


class PayloadTooLargeError(Exception):
    """Exception levée lorsque le corps de la requête dépasse la taille maximale autorisée."""
    pass


class TodoRequestHandler(SimpleHTTPRequestHandler):
    db_path = None
    api_token = None
    is_shared_link_server = False

    LOCAL_ONLY_ROUTES = {
        "/api/storage/change-path",
        "/api/storage/browse",
        "/api/storage/pick",
        "/api/storage/import",
        "/api/storage/export",
        "/api/sync/status",
        "/api/system/update-status",
        "/api/system/apply-update",
        "/api/upload/background",
        "/api/network/info",
        "/api/discord/test",
        "/api/link/host/status",
        "/api/link/host/start",
        "/api/link/host/stop",
        "/api/link/host/rotate-token",
        "/api/link/host/rename",
        "/api/link/host/tunnel/start",
        "/api/link/host/tunnel/stop",
        "/api/link/decode",
    }

    def __init__(self, *args, **kwargs):
        self.service = TodoService(db_path=self.db_path)
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def setup(self):
        super().setup()
        try:
            if self.connection:
                self.connection.settimeout(30.0)
        except Exception:
            pass

    def _hot_reload_backend_modules(self):
        """Recharge à chaud les modules backend et applique les migrations SQLite après une mise à jour 1-clic."""
        global TodoService, send_test_message, check_for_updates, apply_update
        try:
            from . import database as _db_mod
            from . import discord as _discord_mod
            from . import services as _services_mod
            from . import updater as _updater_mod

            _db_mod = importlib.reload(_db_mod)
            _discord_mod = importlib.reload(_discord_mod)
            _services_mod = importlib.reload(_services_mod)
            _updater_mod = importlib.reload(_updater_mod)

            _db_mod.init_db(self.db_path)
            TodoService = _services_mod.TodoService
            send_test_message = _discord_mod.send_test_message
            check_for_updates = _updater_mod.check_for_updates
            apply_update = _updater_mod.apply_update
            self.service = TodoService(db_path=self.db_path)
            return True
        except Exception as err:
            logger.warning("Rechargement à chaud du backend incomplet: %s", err)
            return False

    def log_message(self, format, *args):
        # Silence les logs HTTP répétitifs en console
        pass

    @property
    def server_port(self):
        """Récupère le port réel d'écoute du serveur de façon fiable."""
        if hasattr(self.server, "server_port"):
            return self.server.server_port
        if hasattr(self.server, "server_address") and isinstance(self.server.server_address, tuple):
            return self.server.server_address[1]
        return DEFAULT_PORT

    def _is_local_client(self):
        """Vérifie si la requête provient de la machine hôte elle-même (jamais via serveur partagé/tunnel/proxy)."""
        if getattr(self, "is_shared_link_server", False):
            return False
        headers = getattr(self, "headers", None)
        if headers:
            for proxy_hdr in ("X-Forwarded-For", "Forwarded", "CF-Connecting-IP"):
                if headers.get(proxy_hdr):
                    return False
        if not self.client_address:
            return False
        client_ip = self.client_address[0]
        return client_ip in ("127.0.0.1", "::1", "localhost")

    def _is_host_allowed(self, host_header):
        """Valide l'en-tête Host pour prévenir les attaques par DNS rebinding."""
        if host_header is None:
            return True
        raw = str(host_header).strip().lower()
        if not raw:
            return False
        try:
            parsed = urllib.parse.urlparse(f"http://{raw}")
            hostname = (parsed.hostname or "").lower()
            if parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
                return False
        except ValueError:
            return False
        if not hostname:
            return False

        if hostname in ("127.0.0.1", "localhost", "::1"):
            return True

        try:
            if hostname in {ip.lower() for ip in get_lan_ips()}:
                return True
        except Exception:
            pass

        try:
            for orig in get_extra_allowed_origins():
                o_host = (urllib.parse.urlparse(orig).hostname or "").lower()
                if o_host and hostname == o_host:
                    return True
        except Exception:
            pass

        if getattr(self, "is_shared_link_server", False):
            try:
                t_url = link_manager.tunnel_url
                if t_url:
                    t_host = (urllib.parse.urlparse(t_url).hostname or "").lower()
                    if t_host and hostname == t_host:
                        return True
            except Exception:
                pass
            try:
                ipaddress.ip_address(hostname)
                return True
            except ValueError:
                pass

        return False

    def _check_host(self):
        """Rejette les requêtes dont l'en-tête Host n'est pas autorisé (protection DNS rebinding)."""
        headers = getattr(self, "headers", None)
        host = headers.get("Host") if headers is not None else None
        if not self._is_host_allowed(host):
            self.send_json({"error": "En-tête Host non autorisé"}, status=403)
            return False
        return True

    def list_directory(self, path):
        """Interdit le listing des répertoires statiques (403 Forbidden)."""
        self.send_error(403, "Directory listing forbidden")
        return None

    def _check_auth(self):
        """Vérifie le jeton d'authentification partagé si configuré."""
        if not self.api_token:
            return True
        auth_header = self.headers.get("Authorization", "")
        sent = auth_header.removeprefix("Bearer ").strip() if auth_header.startswith("Bearer ") else auth_header.strip()
        if sent and hmac.compare_digest(sent, self.api_token):
            return True
        self.send_json({"error": "Non autorisé"}, status=401)
        return False

    def _get_allowed_origins(self):
        """Définit la liste stricte des origines CORS autorisées."""
        port = self.server_port
        allowed = {
            f"http://127.0.0.1:{port}",
            f"http://localhost:{port}",
            f"http://[::1]:{port}",
            f"http://127.0.0.1:{DEFAULT_PORT}",
            f"http://localhost:{DEFAULT_PORT}",
            f"http://[::1]:{DEFAULT_PORT}",
        }
        if getattr(self, "is_shared_link_server", False):
            try:
                for ip in get_lan_ips():
                    allowed.add(f"http://{ip}:{port}")
                    allowed.add(f"http://{ip}:{DEFAULT_PORT}")
                allowed.update(get_extra_allowed_origins())
                allowed.update(link_manager.get_active_origins())
            except Exception:
                pass
        return allowed

    def _is_origin_allowed(self, origin):
        """Valide si l'en-tête Origin est autorisé."""
        if not origin:
            return True
        clean = origin.rstrip("/")
        if clean in self._get_allowed_origins():
            return True
        # Sur le serveur de partage authentifié, autoriser aussi l'app locale d'un autre PC (quel que soit son port local)
        if getattr(self, "is_shared_link_server", False):
            parsed = urllib.parse.urlparse(clean)
            if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
                return True
        return False

    def _check_origin(self):
        """Rejette les requêtes d'écriture cross-site ou dont l'en-tête Origin n'est pas autorisé."""
        sec_fetch_site = str(self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_fetch_site == "cross-site":
            self.send_json({"error": "Requête cross-site interdite"}, status=403)
            return False
        origin = self.headers.get("Origin")
        if origin and not self._is_origin_allowed(origin):
            self.send_json({"error": "Origine non autorisée"}, status=403)
            return False
        return True

    def _check_json_content_type(self):
        """Exige Content-Type: application/json sur les requêtes POST/PUT contenant un corps."""
        try:
            content_length = int(self.headers.get("Content-Length", 0))
        except (ValueError, TypeError):
            content_length = 0
        if content_length > 0:
            ct = str(self.headers.get("Content-Type") or "").strip().lower()
            if not ct.startswith("application/json"):
                self.send_json({"error": "Content-Type application/json requis"}, status=415)
                return False
        return True

    @staticmethod
    def _is_api_path(path):
        """Détecte de façon défensive toute route visant l'API."""
        parts = [p for p in path.strip("/").split("/") if p]
        return path.startswith("/api/") or path == "/api" or (bool(parts) and parts[0] == "api")

    def _extract_safe_path(self):
        """Extrait le chemin de requête en rejetant tout multi-slash (//, ///, ////) ou netloc implicite."""
        raw_line = getattr(self, "raw_requestline", None)
        if raw_line:
            try:
                line_str = raw_line.decode("iso-8859-1") if isinstance(raw_line, (bytes, bytearray)) else str(raw_line)
                req_parts = line_str.strip().split()
                if len(req_parts) >= 2:
                    raw_target = req_parts[1].split("?", 1)[0].split("#", 1)[0]
                    if "//" in raw_target or not raw_target.startswith("/"):
                        return None
            except Exception:
                return None
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        if "//" in raw_path or not raw_path.startswith("/"):
            return None
        parsed = urllib.parse.urlparse(self.path)
        if parsed.netloc or "//" in parsed.path:
            return None
        return parsed.path

    def _is_safe_static_path(self):
        """Vérifie que le fichier statique résolu (après résolution des liens symboliques) reste dans STATIC_DIR."""
        fs_path = self.translate_path(self.path)
        static_root = os.path.normcase(os.path.realpath(STATIC_DIR))
        real_target = os.path.normcase(os.path.realpath(fs_path))
        return real_target == static_root or real_target.startswith(static_root + os.sep)

    def send_head(self):
        """Bloque toute traversée par lien symbolique hors de STATIC_DIR avant de servir un fichier statique."""
        if not self._is_safe_static_path():
            self.send_error(403, "Forbidden")
            return None
        return super().send_head()

    def send_response(self, code, message=None):
        self._last_status_code = code
        super().send_response(code, message)

    def _is_cacheable_static_path(self):
        raw_path = (getattr(self, "path", "") or "").split("?", 1)[0].split("#", 1)[0]
        return raw_path.startswith(("/assets/", "/css/", "/js/"))

    def end_headers(self):
        if (
            self._is_cacheable_static_path()
            and getattr(self, "_last_status_code", 200) in (200, 304)
            and getattr(self, "command", "") in ("GET", "HEAD")
        ):
            self.send_header("Cache-Control", "public, max-age=300")
        else:
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' http: https:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
        )
        super().end_headers()

    def send_json(self, data, status=200):
        response_bytes = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response_bytes)))

        # CORS restreint aux origines légitimes (pas de wildcard '*')
        origin = self.headers.get("Origin")
        if origin and self._is_origin_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

        self.end_headers()
        self.wfile.write(response_bytes)

    def parse_id(self, val):
        """Parse de manière sécurisée un entier d'identifiant d'URL compatible SQLite 64-bit."""
        try:
            n = int(val)
            if 0 < n <= 9223372036854775807:
                return n
            return None
        except (ValueError, TypeError, OverflowError):
            return None

    def parse_body(self):
        """Parse le corps JSON de la requête avec limitation stricte de taille (objet JSON requis)."""
        try:
            content_length = int(self.headers.get("Content-Length", 0))
        except (ValueError, TypeError):
            content_length = 0

        if content_length <= 0:
            return {}

        # Limite de taille de payload : 5 Mo
        if content_length > 5 * 1024 * 1024:
            raise PayloadTooLargeError("Corps de requête trop volumineux (max 5 Mo)")

        try:
            raw_body = self.rfile.read(content_length).decode("utf-8")
            parsed = json.loads(raw_body)
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ValueError("Corps JSON invalide")

        if not isinstance(parsed, dict):
            raise ValueError("Le corps JSON doit être un objet")
        return parsed

    def do_OPTIONS(self):
        if not self._check_host():
            return
        if self._extract_safe_path() is None:
            self.send_json({"error": "Chemin invalide"}, status=400)
            return
        origin = self.headers.get("Origin")
        if origin and not self._is_origin_allowed(origin):
            self.send_response(403)
            self.end_headers()
            return

        self.send_response(204)
        if origin and self._is_origin_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()

    def do_HEAD(self):
        try:
            headers = getattr(self, "headers", None)
            host = headers.get("Host") if headers is not None else None
            if not self._is_host_allowed(host):
                self.send_response(403)
                self.end_headers()
                return

            parsed_path = self._extract_safe_path()
            if parsed_path is None:
                self.send_response(400)
                self.end_headers()
                return

            if self._is_api_path(parsed_path):
                if self.api_token:
                    auth_header = self.headers.get("Authorization", "")
                    sent = auth_header.removeprefix("Bearer ").strip() if auth_header.startswith("Bearer ") else auth_header.strip()
                    if not (sent and hmac.compare_digest(sent, self.api_token)):
                        self.send_response(401)
                        self.end_headers()
                        return
                if parsed_path in self.LOCAL_ONLY_ROUTES and not self._is_local_client():
                    self.send_response(403)
                    self.end_headers()
                    return
                self.send_response(405)
                self.end_headers()
                return

            if not self._is_safe_static_path():
                self.send_response(403)
                self.end_headers()
                return

            super().do_HEAD()
        except Exception:
            logger.exception("Erreur sur %s %s", self.command, self.path)
            self.send_response(500)
            self.end_headers()

    def do_GET(self):
        try:
            if not self._check_host():
                return
            path = self._extract_safe_path()
            if path is None:
                self.send_json({"error": "Chemin invalide"}, status=400)
                return

            if self._is_api_path(path):
                if not self._check_auth():
                    return
                if path in self.LOCAL_ONLY_ROUTES and not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return

            if path == "/api/data":
                data = self.service.get_all_data()
                self.send_json(data)
                return

            # GET /api/salons
            if path == "/api/salons":
                self.send_json(self.service.get_salons())
                return

            parts_get = path.strip("/").split("/")

            # GET /api/salons/<id>/export
            if len(parts_get) == 4 and parts_get[0] == "api" and parts_get[1] == "salons" and parts_get[3] == "export":
                salon_id = self.parse_id(parts_get[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                exp = self.service.export_salon(salon_id)
                if exp:
                    self.send_json(exp)
                else:
                    self.send_json({"error": "Salon introuvable"}, status=404)
                return

            # GET /api/salons/active-counts
            if path == "/api/salons/active-counts":
                self.send_json({
                    "counts": self.service.get_all_salons_active_counts(),
                    "global_version": self.service._global_version
                })
                return

            # GET /api/salons/<id>
            if len(parts_get) == 3 and parts_get[0] == "api" and parts_get[1] == "salons":
                salon_id = self.parse_id(parts_get[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                s = self.service.get_salon(salon_id)
                if s:
                    self.send_json(s)
                else:
                    self.send_json({"error": "Salon introuvable"}, status=404)
                return

            # GET /api/sync/status
            if path == "/api/sync/status":
                self.send_json(self.service.get_storage_info())
                return

            # GET /api/sync/check-updates
            if path == "/api/sync/check-updates":
                self.send_json(self.service.check_updates())
                return

            # GET /api/storage/export
            if path == "/api/storage/export":
                self.send_json(self.service.export_backup())
                return

            # GET /api/network/info
            if path == "/api/network/info":
                ips = get_lan_ips()
                port = self.server_port
                self.send_json({
                    "port": port,
                    "local_url": f"http://127.0.0.1:{port}",
                    "network_ips": ips,
                    "network_urls": [f"http://{ip}:{port}" for ip in ips]
                })
                return

            # GET /api/system/update-status
            if path == "/api/system/update-status":
                self.send_json(check_for_updates())
                return

            # GET /api/link/host/status (Local uniquement)
            if path == "/api/link/host/status":
                self.send_json(link_manager.get_status())
                return

            # GET /api/link/devices (Hôte ou appareils authentifiés)
            if path == "/api/link/devices":
                self.send_json({
                    "host_name": link_manager.host_name,
                    "sharing": link_manager.is_sharing,
                    "devices": link_manager.list_devices(),
                })
                return

            if not self._is_safe_static_path():
                self.send_error(403, "Forbidden")
                return

            super().do_GET()
        except Exception:
            logger.exception("Erreur sur %s %s", self.command, self.path)
            self.send_json({"error": "Erreur interne"}, status=500)

    def do_POST(self):
        try:
            if not self._check_host():
                return
            path = self._extract_safe_path()
            if path is None:
                self.send_json({"error": "Chemin invalide"}, status=400)
                return

            if not self._check_origin():
                return

            if not self._check_json_content_type():
                return

            if self._is_api_path(path):
                if not self._check_auth():
                    return
                if path in self.LOCAL_ONLY_ROUTES and not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return

            parts = path.strip("/").split("/")
            payload = self.parse_body()

            # --- Routes Liaison Multi-Utilisateurs / Multi-Appareils ---
            if path == "/api/link/host/start":
                preferred_port = payload.get("port") if isinstance(payload, dict) else None
                host_name = payload.get("host_name") if isinstance(payload, dict) else None
                if host_name:
                    link_manager.set_host_name(host_name)
                status = link_manager.start_sharing(
                    TodoRequestHandler,
                    db_path=self.db_path,
                    preferred_port=preferred_port,
                )
                self.send_json(status)
                return

            if path == "/api/link/host/stop":
                self.send_json(link_manager.stop_sharing())
                return

            if path == "/api/link/host/rotate-token":
                self.send_json(link_manager.rotate_token())
                return

            if path == "/api/link/host/rename":
                new_name = (payload.get("host_name") or "").strip() if isinstance(payload, dict) else ""
                if not new_name:
                    self.send_json({"error": "Nom invalide"}, status=400)
                    return
                link_manager.set_host_name(new_name)
                self.send_json(link_manager.get_status())
                return

            if path == "/api/link/host/tunnel/start":
                res = link_manager.start_tunnel(
                    base_handler_cls=TodoRequestHandler,
                    db_path=self.db_path,
                )
                code = 200 if res.get("ok") else 400
                self.send_json(res, status=code)
                return

            if path == "/api/link/host/tunnel/stop":
                self.send_json(link_manager.stop_tunnel())
                return

            if path == "/api/link/decode":
                raw_code = (payload.get("code") or "") if isinstance(payload, dict) else ""
                decoded = decode_pairing_code(raw_code)
                if not decoded:
                    self.send_json({"error": "Code de liaison invalide"}, status=400)
                    return
                self.send_json(decoded)
                return

            if path == "/api/link/heartbeat":
                client_id = str(payload.get("client_id") or "").strip() if isinstance(payload, dict) else ""
                device_name = str(payload.get("device_name") or "").strip() if isinstance(payload, dict) else ""
                plat = str(payload.get("platform") or "").strip() if isinstance(payload, dict) else ""
                client_ip = self.client_address[0] if self.client_address else ""
                is_host = self._is_local_client()
                devices = link_manager.record_device(
                    client_id=client_id,
                    name=device_name or (link_manager.host_name if is_host else "Appareil connecté"),
                    platform_label=plat,
                    ip=client_ip,
                    is_host=is_host,
                )
                sync_meta = self.service.check_updates()
                self.send_json({
                    "ok": True,
                    "host_name": link_manager.host_name,
                    "sharing": link_manager.is_sharing,
                    "devices": devices,
                    "revision": sync_meta.get("revision", 0),
                })
                return

            # POST /api/salons
            if path == "/api/salons":
                name = (payload.get("name") or "").strip()
                if not name:
                    self.send_json({"error": "Le nom du salon est requis"}, status=400)
                    return
                salon_payload = payload
                if not self._is_local_client():
                    salon_payload = {
                        k: v for k, v in payload.items()
                        if k not in ("discord_webhook_url", "discord_enabled", "discord_author_name")
                    }
                salon = self.service.create_salon(salon_payload)
                self.send_json(salon, status=201)
                return

            # POST /api/salons/import
            if path == "/api/salons/import":
                data_to_import = payload
                if isinstance(payload, dict) and "code" in payload:
                    data_to_import = payload["code"]
                elif isinstance(payload, dict) and "data" in payload and isinstance(payload["data"], dict):
                    data_to_import = payload["data"]
                res = self.service.import_salon(data_to_import)
                if res:
                    self.send_json(res, status=201)
                else:
                    self.send_json({"error": "Format de salon importé ou code d'invitation invalide"}, status=400)
                return

            # POST /api/salons/<id>/export-file
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "salons" and parts[3] == "export-file":
                if not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                res = self.service.export_salon_to_file(salon_id)
                if res:
                    self.send_json(res, status=200)
                else:
                    self.send_json({"error": "Salon introuvable"}, status=404)
                return

            # POST /api/salons/<id>/import
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "salons" and parts[3] == "import":
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                res = self.service.import_salon(payload, target_salon_id=salon_id)
                if res:
                    self.send_json(res, status=200)
                else:
                    self.send_json({"error": "Format d'import invalide"}, status=400)
                return

            # POST /api/salons/<id>/heartbeat
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "salons" and parts[3] == "heartbeat":
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                client_id = str(payload.get("client_id") or "").strip()
                if not client_id:
                    client_id = self.client_address[0]
                client_name = str(payload.get("client_name") or "Membre").strip()
                client_version = payload.get("version")

                self.service.record_presence(salon_id, client_id, client_name)
                current_version = self.service.get_salon_version(salon_id)
                active_count = self.service.get_active_member_count(salon_id)
                all_counts = self.service.get_all_salons_active_counts()

                needs_refresh = False
                if client_version is not None and client_version != current_version:
                    needs_refresh = True

                self.send_json({
                    "salon_id": salon_id,
                    "version": current_version,
                    "needs_refresh": needs_refresh,
                    "active_members_count": active_count,
                    "all_salons_counts": all_counts
                })
                return

            # POST /api/salons/<id>/discord/test
            if len(parts) == 5 and parts[0] == "api" and parts[1] == "salons" and parts[3] == "discord" and parts[4] == "test":
                if not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                webhook_url = (payload.get("webhook_url") or "").strip()
                if not webhook_url or webhook_url.startswith("••••") or payload.get("use_saved"):
                    webhook_url = self.service.get_raw_salon_setting(salon_id, "discord_webhook_url") or ""

                if not webhook_url:
                    self.send_json({
                        "success": False,
                        "message": "Aucune URL de webhook configurée pour ce salon. Veuillez saisir l'URL Discord de votre salon."
                    }, status=400)
                    return

                author_name = (payload.get("author_name") or "").strip()
                if not author_name:
                    author_name = self.service.get_raw_salon_setting(salon_id, "discord_author_name") or "Utilisateur ToDoList"

                ok, msg = send_test_message(webhook_url, author_name=author_name)
                if ok and not webhook_url.startswith("••••"):
                    try:
                        self.service.update_salon(salon_id, {
                            "discord_webhook_url": webhook_url,
                            "discord_enabled": 1,
                            "discord_author_name": author_name
                        })
                    except Exception:
                        pass
                self.send_json({"success": ok, "message": msg}, status=200 if ok else 400)
                return

            # POST /api/folders/<id>/reset
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "folders" and parts[3] == "reset":
                folder_id = self.parse_id(parts[2])
                if not folder_id:
                    self.send_json({"error": "Identifiant de dossier invalide"}, status=400)
                    return
                self.service.reset_folder_tasks(folder_id)
                self.send_json({"success": True})
                return

            # POST /api/folders/reorder
            if path == "/api/folders/reorder":
                folder_ids = payload.get("folder_ids") or payload.get("order") or []
                self.service.reorder_folders(folder_ids)
                self.send_json({"success": True})
                return

            # POST /api/folders
            if path == "/api/folders":
                folder = self.service.create_folder(payload)
                track_feature("folder.create")
                self.send_json(folder, status=201)
                return

            # POST /api/tasks
            if path == "/api/tasks":
                title = (payload.get("title") or "").strip()
                if not title:
                    self.send_json({"error": "Le titre est requis"}, status=400)
                    return
                task = self.service.create_task(payload)
                track_feature("task.create")
                self.send_json(task, status=201)
                return

            # POST /api/tasks/clear-completed
            if path == "/api/tasks/clear-completed":
                folder_id = payload.get("folder_id")
                if folder_id is not None:
                    folder_id = self.parse_id(folder_id)
                self.service.clear_completed(folder_id)
                track_feature("task.clear_completed")
                self.send_json({"success": True})
                return

            # POST /api/storage/change-path
            if path == "/api/storage/change-path":
                target_path = payload.get("target_path")
                action = payload.get("action", "connect")
                res = self.service.change_storage_path(target_path, action=action)
                self.send_json(res)
                return

            # POST /api/storage/browse
            if path == "/api/storage/browse":
                chosen = ""
                try:
                    proc = subprocess.run(
                        [
                            "zenity",
                            "--file-selection",
                            "--save",
                            "--confirm-overwrite",
                            "--filename=todolist.db",
                            "--file-filter=Base de données SQLite (*.db)|*.db",
                            "--file-filter=Tous les fichiers|*",
                            "--title=Choisir l'emplacement partagé de la base ToDoList"
                        ],
                        capture_output=True,
                        text=True,
                        timeout=120
                    )
                    if proc.returncode == 0:
                        chosen = proc.stdout.strip()
                except Exception:
                    chosen = ""
                self.send_json({"path": chosen})
                return

            # POST /api/storage/import
            if path == "/api/storage/import":
                mode = payload.get("mode", "merge")
                data = payload.get("data") or payload
                res = self.service.import_backup(data, mode=mode)
                self.send_json({"success": True, "data": res})
                return

            # POST /api/discord/test
            if path == "/api/discord/test":
                webhook_url = (payload.get("webhook_url") or "").strip()
                # Si l'URL envoyée est vide ou masquée, utiliser l'URL stockée en base
                if not webhook_url or webhook_url.startswith("••••") or payload.get("use_saved"):
                    webhook_url = self.service.get_raw_setting("discord_webhook_url") or ""

                if not webhook_url:
                    self.send_json({
                        "success": False,
                        "message": "Aucune URL de webhook configurée. Veuillez saisir l'URL de votre salon Discord."
                    }, status=400)
                    return

                author_name = (payload.get("author_name") or "").strip()
                if not author_name:
                    author_name = self.service.get_raw_setting("discord_author_name") or "Utilisateur ToDoList"

                ok, msg = send_test_message(webhook_url, author_name=author_name)
                if ok and not webhook_url.startswith("••••"):
                    # Enregistrer immédiatement en base si le test est concluant
                    try:
                        self.service.update_settings({
                            "discord_webhook_url": webhook_url,
                            "discord_enabled": "1",
                            "discord_author_name": author_name
                        })
                    except Exception:
                        pass
                self.send_json({"success": ok, "message": msg}, status=200 if ok else 400)
                return

            # POST /api/system/apply-update
            if path == "/api/system/apply-update":
                res = apply_update(db_path=self.db_path)
                if res.get("success") and res.get("backend_changed"):
                    res["backend_reloaded"] = self._hot_reload_backend_modules()
                self.send_json(res, status=200 if res.get("success") else 500)
                return

            # POST /api/upload/background (Upload d'image personnalisée de fond)
            if path == "/api/upload/background":
                raw_image = payload.get("image") or ""
                if not raw_image or not isinstance(raw_image, str):
                    self.send_json({"error": "Aucune image fournie"}, status=400)
                    return

                if "," in raw_image:
                    _, base64_data = raw_image.split(",", 1)
                else:
                    base64_data = raw_image

                try:
                    img_bytes = base64.b64decode(base64_data, validate=True)
                except Exception:
                    try:
                        img_bytes = base64.b64decode(base64_data)
                    except Exception:
                        self.send_json({"error": "Format d'encodage base64 invalide"}, status=400)
                        return

                if len(img_bytes) > 5 * 1024 * 1024:
                    self.send_json({"error": "L'image dépasse la limite de 5 Mo"}, status=413)
                    return

                # Validation stricte des magic bytes (JPEG, PNG ou WebP uniquement)
                if img_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
                    ext = "png"
                elif img_bytes.startswith(b"\xff\xd8\xff"):
                    ext = "jpg"
                elif len(img_bytes) >= 12 and img_bytes[:4] == b"RIFF" and img_bytes[8:12] == b"WEBP":
                    ext = "webp"
                else:
                    self.send_json({"error": "Format d'image non supporté (PNG, JPEG ou WebP requis)"}, status=400)
                    return

                # Sauvegarder dans static/assets/
                is_folder_scope = payload.get("scope") == "folder"
                raw_folder_id = payload.get("folder_id")
                folder_id = None
                if raw_folder_id is not None and raw_folder_id != "":
                    folder_id = self.parse_id(raw_folder_id)
                    if not folder_id:
                        self.send_json({"error": "Identifiant de dossier invalide"}, status=400)
                        return

                timestamp = int(time.time() * 1000)

                if is_folder_scope and folder_id:
                    target_filename = f"folder-bg-{folder_id}.{ext}"
                elif is_folder_scope:
                    target_filename = f"folder-bg-{timestamp}.{ext}"
                else:
                    target_filename = f"custom-background.{ext}"

                assets_dir = os.path.realpath(os.path.join(STATIC_DIR, "assets"))
                target_path = os.path.join(assets_dir, target_filename)
                real_target = os.path.realpath(target_path)
                if not os.path.normcase(real_target).startswith(os.path.normcase(assets_dir) + os.sep):
                    self.send_json({"error": "Chemin cible invalide"}, status=400)
                    return

                os.makedirs(assets_dir, exist_ok=True)
                with open(real_target, "wb") as f:
                    f.write(img_bytes)

                relative_url = f"/assets/{target_filename}?t={timestamp}"
                bg_value = f"url('{relative_url}') center / cover no-repeat fixed #08090c"

                if not is_folder_scope:
                    # Mettre à jour les settings en base uniquement si c'est pour le thème global
                    self.service.update_settings({"main_background": bg_value})

                self.send_json({
                    "success": True,
                    "url": relative_url,
                    "bg_value": bg_value
                })
                return

            self.send_json({"error": "Route introuvable"}, status=404)
        except PayloadTooLargeError:
            self.send_json({"error": "Payload trop volumineux (max 5 Mo)"}, status=413)
        except ValueError as e:
            self.send_json({"error": str(e)}, status=400)
        except Exception:
            logger.exception("Erreur sur %s %s", self.command, self.path)
            self.send_json({"error": "Erreur interne"}, status=500)

    def do_PUT(self):
        try:
            if not self._check_host():
                return
            path = self._extract_safe_path()
            if path is None:
                self.send_json({"error": "Chemin invalide"}, status=400)
                return

            if not self._check_origin():
                return

            if not self._check_json_content_type():
                return

            if self._is_api_path(path):
                if not self._check_auth():
                    return
                if path in self.LOCAL_ONLY_ROUTES and not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return

            parts = path.strip("/").split("/")
            payload = self.parse_body()

            # PUT /api/settings
            if path == "/api/settings":
                if not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return
                settings = self.service.update_settings(payload)
                self.send_json(settings)
                return

            # PUT /api/salons/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "salons":
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                salon_payload = payload
                if not self._is_local_client():
                    salon_payload = {
                        k: v for k, v in payload.items()
                        if k not in ("discord_webhook_url", "discord_enabled", "discord_author_name")
                    }
                updated = self.service.update_salon(salon_id, salon_payload)
                if updated:
                    self.send_json(updated)
                else:
                    self.send_json({"error": "Salon introuvable"}, status=404)
                return

            # PUT /api/folders/reorder
            if path == "/api/folders/reorder":
                folder_ids = payload.get("folder_ids") or payload.get("order") or []
                self.service.reorder_folders(folder_ids)
                self.send_json({"success": True})
                return

            # PUT /api/folders/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "folders":
                folder_id = self.parse_id(parts[2])
                if not folder_id:
                    self.send_json({"error": "Identifiant de dossier invalide"}, status=400)
                    return
                updated = self.service.update_folder(folder_id, payload)
                if updated:
                    self.send_json(updated)
                else:
                    self.send_json({"error": "Dossier introuvable"}, status=404)
                return

            # PUT /api/tasks/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "tasks":
                task_id = self.parse_id(parts[2])
                if not task_id:
                    self.send_json({"error": "Identifiant de tâche invalide"}, status=400)
                    return
                updated = self.service.update_task(task_id, payload)
                if updated:
                    track_feature("task.complete" if payload.get("completed") else "task.update")
                    self.send_json(updated)
                else:
                    self.send_json({"error": "Tâche introuvable"}, status=404)
                return

            self.send_json({"error": "Route introuvable"}, status=404)
        except PayloadTooLargeError:
            self.send_json({"error": "Payload trop volumineux (max 5 Mo)"}, status=413)
        except ValueError as e:
            self.send_json({"error": str(e)}, status=400)
        except Exception:
            logger.exception("Erreur sur %s %s", self.command, self.path)
            self.send_json({"error": "Erreur interne"}, status=500)

    def do_DELETE(self):
        try:
            if not self._check_host():
                return
            path = self._extract_safe_path()
            if path is None:
                self.send_json({"error": "Chemin invalide"}, status=400)
                return

            if not self._check_origin():
                return

            if self._is_api_path(path):
                if not self._check_auth():
                    return
                if path in self.LOCAL_ONLY_ROUTES and not self._is_local_client():
                    self.send_json({"error": "Action réservée à la machine hôte"}, status=403)
                    return

            parts = path.strip("/").split("/")

            # DELETE /api/salons/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "salons":
                salon_id = self.parse_id(parts[2])
                if not salon_id:
                    self.send_json({"error": "Identifiant de salon invalide"}, status=400)
                    return
                ok, msg = self.service.delete_salon(salon_id)
                if ok:
                    self.send_json({"success": True, "message": msg})
                else:
                    self.send_json({"error": msg}, status=400)
                return

            # DELETE /api/folders/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "folders":
                folder_id = self.parse_id(parts[2])
                if not folder_id:
                    self.send_json({"error": "Identifiant de dossier invalide"}, status=400)
                    return
                self.service.delete_folder(folder_id)
                self.send_json({"success": True})
                return

            # DELETE /api/tasks/<id>
            if len(parts) == 3 and parts[0] == "api" and parts[1] == "tasks":
                task_id = self.parse_id(parts[2])
                if not task_id:
                    self.send_json({"error": "Identifiant de tâche invalide"}, status=400)
                    return
                self.service.delete_task(task_id)
                self.send_json({"success": True})
                return

            self.send_json({"error": "Route introuvable"}, status=404)
        except Exception:
            logger.exception("Erreur sur %s %s", self.command, self.path)
            self.send_json({"error": "Erreur interne"}, status=500)
