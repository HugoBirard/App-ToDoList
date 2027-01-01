"""
Tests de sécurité complets pour valider la résolution de toutes les vulnérabilités identifiées.
Couvre : Authentification, CORS / Anti-CSRF, Restrictions réseau sur routes d'admin,
Masquage de secrets Discord, Protection contre les injections XSS/CSS et limitation des payloads.
"""

import base64
import hmac
import http.client
import json
import os
import socket
import tempfile
import threading
import unittest
import urllib.request
import urllib.error
import zlib
from http.server import ThreadingHTTPServer

from backend.database import init_db
from backend.discord import is_valid_discord_webhook, _NoRedirectHandler
from backend.handlers import TodoRequestHandler
from backend.linking import encode_pairing_code, decode_pairing_code
from backend.services import TodoService, _safe_color, _safe_bg_type, _safe_bg_value, _safe_main_background
from backend.window_gtk4 import extract_primary_hex_color


class SecurityTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.db_path = os.path.join(cls.temp_dir.name, "test_security.db")
        init_db(cls.db_path)

        cls.secret_token = "MonJetonUltraSecret123"

        # Serveur de test avec token activé pour valider l'authentification
        class AuthHandler(TodoRequestHandler):
            db_path = cls.db_path
            api_token = cls.secret_token

        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), AuthHandler)
        cls.port = cls.httpd.server_address[1]
        cls.base_url = f"http://127.0.0.1:{cls.port}"

        cls.server_thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.server_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.temp_dir.cleanup()

    def _request(self, method, path, data=None, headers=None):
        url = f"{self.base_url}{path}"
        body = json.dumps(data).encode("utf-8") if data is not None else None
        req = urllib.request.Request(url, data=body, method=method)
        req.add_header("Content-Type", "application/json")
        if headers:
            for k, v in headers.items():
                req.add_header(k, v)

        try:
            with urllib.request.urlopen(req) as resp:
                status = resp.status
                resp_headers = resp.headers
                raw = resp.read().decode("utf-8")
                try:
                    content = json.loads(raw)
                except Exception:
                    content = raw
                return status, content, resp_headers
        except urllib.error.HTTPError as e:
            resp_headers = e.headers
            try:
                content = json.loads(e.read().decode("utf-8"))
            except Exception:
                content = None
            finally:
                e.close()
            return e.code, content, resp_headers

    # ------------------------------------------------------------------------
    # 🔴 FAILLE 1 : Authentification par jeton
    # ------------------------------------------------------------------------

    def test_auth_missing_token_returns_401(self):
        """Une requête API sans jeton sur un serveur protégé doit renvoyer 401."""
        status, content, _ = self._request("GET", "/api/data")
        self.assertEqual(status, 401)
        self.assertIn("error", content)

    def test_auth_invalid_token_returns_401(self):
        """Une requête avec un mauvais jeton doit renvoyer 401."""
        headers = {"Authorization": "Bearer MauvaisToken"}
        status, content, _ = self._request("GET", "/api/data", headers=headers)
        self.assertEqual(status, 401)

    def test_auth_valid_token_returns_200(self):
        """Une requête avec le bon jeton Bearer doit être acceptée (200)."""
        headers = {"Authorization": f"Bearer {self.secret_token}"}
        status, content, _ = self._request("GET", "/api/data", headers=headers)
        self.assertEqual(status, 200)
        self.assertIn("folders", content)

    # ------------------------------------------------------------------------
    # 🔴 FAILLE 2 : CORS et Protection Anti-CSRF / Origin Validation
    # ------------------------------------------------------------------------

    def test_cors_no_wildcard_for_unknown_origin(self):
        """Un site tiers malveillant ne doit jamais recevoir Access-Control-Allow-Origin: *"""
        headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "Origin": "http://evil-site.com"
        }
        status, content, resp_headers = self._request("GET", "/api/data", headers=headers)
        self.assertNotEqual(resp_headers.get("Access-Control-Allow-Origin"), "*")
        self.assertNotEqual(resp_headers.get("Access-Control-Allow-Origin"), "http://evil-site.com")

    def test_cors_mutation_rejected_from_unauthorized_origin(self):
        """Toute mutation (POST/PUT/DELETE) émise avec un Origin non autorisé doit être bloquée en 403."""
        headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "Origin": "http://malicious-website.org"
        }
        status, content, _ = self._request("POST", "/api/tasks", {"title": "XSRF Task"}, headers=headers)
        self.assertEqual(status, 403)
        self.assertIn("Origine non autorisée", content.get("error", ""))

    def test_cors_preflight_rejected_for_unauthorized_origin(self):
        """Une requête pre-flight OPTIONS d'une origine non autorisée doit renvoyer 403."""
        headers = {"Origin": "http://attacker.com"}
        status, _, resp_headers = self._request("OPTIONS", "/api/tasks", headers=headers)
        self.assertEqual(status, 403)

    def test_cors_allowed_for_legitimate_origin(self):
        """Une requête émise depuis la même application locale doit renvoyer l'en-tête CORS spécifique."""
        legit_origin = f"http://127.0.0.1:{self.port}"
        headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "Origin": legit_origin
        }
        status, content, resp_headers = self._request("GET", "/api/data", headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual(resp_headers.get("Access-Control-Allow-Origin"), legit_origin)

    # ------------------------------------------------------------------------
    # 🔴 FAILLE 3 : Routes d'administration restreintes à l'hôte local
    # ------------------------------------------------------------------------

    def test_admin_routes_blocked_for_remote_client_ip(self):
        """Les routes sensibles (/api/storage/*, /api/sync/status, /api/system/*) doivent refuser les IP distantes (403)."""
        handler = TodoRequestHandler.__new__(TodoRequestHandler)
        handler.client_address = ("192.168.1.55", 54321)
        self.assertFalse(handler._is_local_client())

        handler.client_address = ("127.0.0.1", 12345)
        self.assertTrue(handler._is_local_client())

        handler.client_address = ("::1", 12345)
        self.assertTrue(handler._is_local_client())

        # Vérifier que les nouvelles routes système sont protégées
        self.assertIn("/api/system/update-status", TodoRequestHandler.LOCAL_ONLY_ROUTES)
        self.assertIn("/api/system/apply-update", TodoRequestHandler.LOCAL_ONLY_ROUTES)

    # ------------------------------------------------------------------------
    # 🟠 FAILLE 4 : Masquage et protection des Webhooks Discord
    # ------------------------------------------------------------------------

    def test_discord_webhook_url_masked_in_get_data(self):
        """L'URL complète du webhook Discord ne doit jamais fuiter dans /api/data ni dans l'export."""
        service = TodoService(self.db_path)
        real_webhook = "https://discord.com/api/webhooks/9876543210/abcdefsecretkeyxyz"
        service.update_settings({"discord_webhook_url": real_webhook})

        data = service.get_all_data()
        returned_url = data["settings"].get("discord_webhook_url")
        self.assertNotEqual(returned_url, real_webhook)
        self.assertTrue(returned_url.startswith("••••"))
        self.assertTrue(returned_url.endswith("yxyz"))
        self.assertTrue(data["settings"].get("discord_webhook_configured"))

        # Vérifier que le backup exporte aussi la valeur masquée
        backup = service.export_backup()
        self.assertNotEqual(backup["data"]["settings"].get("discord_webhook_url"), real_webhook)

    def test_discord_webhook_not_overwritten_by_masked_value(self):
        """Renvoyer une valeur masquée commençant par •••• ne doit pas écraser l'URL secrète en base."""
        service = TodoService(self.db_path)
        real_webhook = "https://discord.com/api/webhooks/9876543210/mysecrettoken"
        service.update_settings({"discord_webhook_url": real_webhook})

        # Simuler une mise à jour des réglages où le frontend renvoie la valeur masquée
        service.update_settings({
            "discord_webhook_url": "••••oken",
            "discord_author_name": "AntigravityBot"
        })

        # Vérifier en base directement que la vraie URL est restée intacte
        conn = service._conn()
        cursor = conn.cursor()
        cursor.execute("SELECT value FROM settings WHERE key = 'discord_webhook_url'")
        val_in_db = cursor.fetchone()["value"]
        conn.close()

        self.assertEqual(val_in_db, real_webhook)

    # ------------------------------------------------------------------------
    # 🟠 FAILLE 5 : Validation stricte des couleurs et XSS / CSS Injection
    # ------------------------------------------------------------------------

    def test_safe_color_rejects_xss_and_css_injections(self):
        """Les tentatives d'injection HTML/CSS dans le champ couleur doivent être neutralisées."""
        # Tentatives XSS
        self.assertEqual(_safe_color('"><script>alert(1)</script>'), "#6366f1")
        self.assertEqual(_safe_color('"><svg onload=alert(1)>'), "#6366f1")
        self.assertEqual(_safe_color("red; background: url('evil.com')"), "#6366f1")
        self.assertEqual(_safe_color("javascript:alert(1)"), "#6366f1")

        # Couleurs valides acceptées
        self.assertEqual(_safe_color("#4f46e5"), "#4f46e5")
        self.assertEqual(_safe_color("#fff"), "#fff")
        self.assertEqual(_safe_color("#10B981"), "#10B981")
        self.assertEqual(_safe_color("#12345678"), "#12345678")

        # Longueurs non-CSS rejetées (5 chars, 7 chars ne sont pas des couleurs CSS)
        self.assertEqual(_safe_color("#12345"), "#6366f1")     # 5 hex chars → invalide
        self.assertEqual(_safe_color("#1234567"), "#6366f1")   # 7 hex chars → invalide

    def test_safe_bg_type_whitelist(self):
        """bg_type doit être restreint aux valeurs autorisées."""
        self.assertEqual(_safe_bg_type("solid"), "solid")
        self.assertEqual(_safe_bg_type("gradient"), "gradient")
        self.assertEqual(_safe_bg_type("default"), "default")
        self.assertEqual(_safe_bg_type("<script>evil()</script>"), "default")
        self.assertEqual(_safe_bg_type("unknown_type"), "default")

    def test_folder_creation_sanitizes_color_and_bg(self):
        """La création de dossier via TodoService applique l'assainissement de couleur."""
        service = TodoService(self.db_path)
        folder = service.create_folder({
            "name": "Dossier Test Sécurité",
            "color": '"><svg onload=alert(1)>',
            "bg_type": "invalid_type",
            "bg_color1": '"><img src=x onerror=alert(1)>'
        })
        self.assertEqual(folder["color"], "#4f46e5")
        self.assertEqual(folder["bg_type"], "default")
        self.assertEqual(folder["bg_color1"], "")

    # ------------------------------------------------------------------------
    # 🟡 FAILLE 6 : Non-divulgation des erreurs internes (pas de "details")
    # ------------------------------------------------------------------------

    def test_internal_server_error_does_not_leak_details(self):
        """En cas d'exception non gérée, la réponse 500 ne doit jamais divulguer de stack trace ou détails."""
        # On simule un crash en envoyant un id de suppression qui ferait planter le service
        original_delete = TodoService.delete_task

        def crashing_delete(service_self, task_id):
            raise RuntimeError("Database connection string: /home/secret/passwords.db")

        TodoService.delete_task = crashing_delete
        try:
            headers = {"Authorization": f"Bearer {self.secret_token}"}
            status, content, _ = self._request("DELETE", "/api/tasks/1", headers=headers)
            self.assertEqual(status, 500)
            self.assertEqual(content, {"error": "Erreur interne"})
            self.assertNotIn("details", content)
            self.assertNotIn("passwords", json.dumps(content))
        finally:
            TodoService.delete_task = original_delete

    # ------------------------------------------------------------------------
    # 🟡 FAILLE 9 : Protection contre les requêtes trop volumineuses (DoS 413)
    # ------------------------------------------------------------------------

    def test_payload_too_large_returns_413(self):
        """Une requête dépassant 5 Mo doit être rejetée avec le code HTTP 413."""
        # Test direct du handler sur un Content-Length excessif
        class MockServer:
            server_port = 4848

        class MockHandler(TodoRequestHandler):
            def __init__(self):
                self.server = MockServer()
                self.headers = {"Content-Length": str(6 * 1024 * 1024)}

        handler = MockHandler()
        with self.assertRaises(Exception) as ctx:
            handler.parse_body()
        self.assertIn("volumineux", str(ctx.exception).lower())

    # ------------------------------------------------------------------------
    # 🟠 FAILLE 10 : import_backup ne doit pas écraser les secrets masqués
    # ------------------------------------------------------------------------

    def test_import_backup_does_not_overwrite_secret_with_masked_value(self):
        """Importer un backup contenant une valeur masquée (••••) ne doit pas écraser le vrai secret en base."""
        service = TodoService(self.db_path)
        real_webhook = "https://discord.com/api/webhooks/111222333/realSecretToken"
        service.update_settings({"discord_webhook_url": real_webhook})

        # Simuler un backup JSON issu d'une autre machine (valeur masquée dans le backup)
        fake_backup = {
            "folders": [],
            "tasks": [],
            "settings": {
                "discord_webhook_url": "••••oken",   # valeur masquée issue de get_all_data()
                "discord_author_name": "BackupBot"
            }
        }
        service.import_backup(fake_backup, mode="merge")

        # La vraie URL en base doit être INCHANGÉE
        conn = service._conn()
        cursor = conn.cursor()
        cursor.execute("SELECT value FROM settings WHERE key = 'discord_webhook_url'")
        val_in_db = cursor.fetchone()["value"]
        conn.close()

        self.assertEqual(val_in_db, real_webhook,
                         "import_backup a écrasé le vrai webhook par la valeur masquée !")

        # Les réglages non-sensibles doivent bien être importés
        data = service.get_all_data()
        self.assertEqual(data["settings"].get("discord_author_name"), "BackupBot")

    def test_safe_main_background_rejects_css_injection(self):
        """main_background doit accepter hex, gradient, thèmes locaux /assets/ et rejeter toute injection CSS."""
        self.assertEqual(_safe_main_background("#090a0d"), "#090a0d")
        grad = "linear-gradient(135deg, #08090c 0%, #1a1e2b 100%)"
        self.assertEqual(_safe_main_background(grad), grad)
        local_theme = 'url("/assets/themes/street-brick-graffiti.svg") center / cover no-repeat fixed #0b0c10'
        self.assertEqual(_safe_main_background(local_theme), local_theme)

        self.assertNotIn("evil.com", _safe_main_background("url('https://evil.com/leak.png')"))
        self.assertNotIn(";", _safe_main_background("#000; background-image: url(https://evil.com)"))
        self.assertNotIn("<script>", _safe_main_background("<script>alert(1)</script>"))

    # ------------------------------------------------------------------------
    # 🔴 AUDIT REGRESSION TESTS (CRITICAL / HIGH / MEDIUM / LOW)
    # ------------------------------------------------------------------------

    def test_upload_background_rejects_folder_id_traversal_and_invalid_magic(self):
        """folder_id path traversal et fichiers non-images doivent être rejetés en 400."""
        tiny_png_b64 = (
            "data:image/png;base64,"
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        )
        headers = {"Authorization": f"Bearer {self.secret_token}"}

        # 1. Path traversal via folder_id
        status, content, _ = self._request("POST", "/api/upload/background", {
            "image": tiny_png_b64,
            "scope": "folder",
            "folder_id": "../../pwned"
        }, headers=headers)
        self.assertEqual(status, 400)
        self.assertIn("invalide", content.get("error", "").lower())

        # 2. Fichier HTML/JS déguisé en image/png (magic bytes invalides)
        fake_img_b64 = "data:image/png;base64," + base64.b64encode(b"<html><script>alert(1)</script></html>").decode("ascii")
        status2, content2, _ = self._request("POST", "/api/upload/background", {
            "image": fake_img_b64,
            "scope": "folder",
            "folder_id": 99
        }, headers=headers)
        self.assertEqual(status2, 400)
        self.assertIn("format", content2.get("error", "").lower())

        # 3. Routes locales sensibles présentes dans LOCAL_ONLY_ROUTES
        for route in ("/api/upload/background", "/api/network/info", "/api/discord/test"):
            self.assertIn(route, TodoRequestHandler.LOCAL_ONLY_ROUTES)

    def test_import_salon_rejects_zlib_bomb_and_excessive_items(self):
        """import_salon doit bloquer les bombes zlib (> 2 Mo décompressés) et les limites d'éléments."""
        service = TodoService(self.db_path)

        # 1. Bombe zlib : 4 Mo de zéros compressés en quelques Ko
        bomb_raw = b"A" * (4 * 1024 * 1024)
        bomb_compressed = zlib.compress(bomb_raw, level=9)
        bomb_code = "TDL1_" + base64.urlsafe_b64encode(bomb_compressed).decode("ascii")
        self.assertIsNone(service.import_salon(bomb_code))

        # 2. Dépassement limite de dossiers (> 200)
        too_many_folders = {
            "salon": {"name": "Flood Salon"},
            "folders": [{"id": i, "name": f"F{i}"} for i in range(250)],
            "tasks": []
        }
        self.assertIsNone(service.import_salon(too_many_folders))

    def test_host_header_dns_rebinding_protection(self):
        """Les requêtes avec un en-tête Host externe non autorisé doivent être rejetées en 403."""
        headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "Host": "evil.attacker.com:4848"
        }
        status_get, content_get, _ = self._request("GET", "/api/data", headers=headers)
        self.assertEqual(status_get, 403)
        self.assertIn("Host", content_get.get("error", ""))

        status_post, _, _ = self._request("POST", "/api/tasks", {"title": "Rebind"}, headers=headers)
        self.assertEqual(status_post, 403)

        status_opt, _, _ = self._request("OPTIONS", "/api/tasks", headers={"Host": "evil.attacker.com"})
        self.assertEqual(status_opt, 403)

    def test_forwarded_headers_disable_local_client_trust(self):
        """La présence de X-Forwarded-For / Forwarded / CF-Connecting-IP doit empêcher _is_local_client()."""
        headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "X-Forwarded-For": "203.0.113.42"
        }
        # Route LOCAL_ONLY_ROUTES bloquée
        status_net, _, _ = self._request("GET", "/api/network/info", headers=headers)
        self.assertEqual(status_net, 403)

        # POST /api/salons/1/export-file bloqué pour client non-local
        status_exp, _, _ = self._request("POST", "/api/salons/1/export-file", headers=headers)
        self.assertEqual(status_exp, 403)

        # PUT /api/settings bloqué pour client non-local
        status_set, _, _ = self._request("PUT", "/api/settings", {"main_background": "#000000"}, headers=headers)
        self.assertEqual(status_set, 403)

    def test_get_raw_salon_setting_sql_injection_allowlist(self):
        """get_raw_salon_setting doit rejeter toute colonne hors liste blanche (anti-SQLi)."""
        service = TodoService(self.db_path)
        with self.assertRaises(ValueError):
            service.get_raw_salon_setting(1, "name FROM sqlite_master --")
        with self.assertRaises(ValueError):
            service.get_raw_salon_setting(1, "1; DROP TABLE salons;--")
        # Clé légitime autorisée
        self.assertIsNotNone(service.get_raw_salon_setting(1, "name"))

    def test_discord_webhook_path_traversal_and_no_redirect(self):
        """is_valid_discord_webhook doit rejeter path traversal, port, query, fragment et userinfo."""
        valid_tok = "abcdefghijklmnopqrstuvwxyz0123456789_ABCD"
        self.assertTrue(is_valid_discord_webhook(f"https://discord.com/api/webhooks/123456789012345678/{valid_tok}"))
        self.assertFalse(is_valid_discord_webhook("https://discord.com/api/webhooks/123456789012345678/../../users/@me"))
        self.assertFalse(is_valid_discord_webhook(f"https://discord.com:443/api/webhooks/123456789012345678/{valid_tok}"))
        self.assertFalse(is_valid_discord_webhook(f"https://user@discord.com/api/webhooks/123456789012345678/{valid_tok}"))
        self.assertFalse(is_valid_discord_webhook(f"https://discord.com/api/webhooks/123456789012345678/{valid_tok}?wait=1"))
        self.assertFalse(is_valid_discord_webhook(f"https://discord.com/api/webhooks/123456789012345678/{valid_tok}#x"))

        # Vérifier que le gestionnaire anti-redirection lève HTTPError
        handler = _NoRedirectHandler()
        dummy_req = urllib.request.Request(f"https://discord.com/api/webhooks/123456789012345678/{valid_tok}")
        with self.assertRaises(urllib.error.HTTPError):
            handler.redirect_request(dummy_req, None, 302, "Found", {}, "https://169.254.169.254/latest")

    def test_directory_listing_returns_403(self):
        """Le listing des répertoires statiques doit renvoyer 403 Forbidden."""
        status, _, _ = self._request("GET", "/assets/")
        self.assertEqual(status, 403)
        status_js, _, _ = self._request("GET", "/js/")
        self.assertEqual(status_js, 403)

    def test_non_dict_json_body_returns_400(self):
        """Un corps JSON non-objet (liste, chaîne, nombre) doit renvoyer 400 au lieu de 500."""
        headers = {"Authorization": f"Bearer {self.secret_token}"}
        for bad_payload in ([1, 2, 3], "just-a-string", 42):
            status, content, _ = self._request("POST", "/api/tasks", bad_payload, headers=headers)
            self.assertEqual(status, 400)
            self.assertIn("error", content)

    def test_safe_bg_value_and_gtk_hex_injection_blocked(self):
        """_safe_bg_value et extract_primary_hex_color doivent neutraliser les injections CSS/SVG."""
        self.assertEqual(_safe_bg_value("url('https://evil.com/x.png')", "image"), "")
        self.assertEqual(_safe_bg_value("data:image/svg+xml;base64,PHN2Zz4=", "image"), "")
        self.assertEqual(_safe_bg_value("/assets/a.png'); background: red; ('", "image"), "")
        self.assertEqual(_safe_bg_value("/assets/folder-bg-1.png", "image"), "/assets/folder-bg-1.png")
        self.assertEqual(extract_primary_hex_color("#}; window { background: red; }"), "#08090c")

    def test_change_storage_path_blocks_outside_allowed_roots(self):
        """change_storage_path doit refuser les chemins hors répertoire utilisateur / data / tmp."""
        service = TodoService(self.db_path)
        outside = r"C:\Windows\System32\evil_todolist.db" if os.name == "nt" else "/etc/evil_todolist.db"
        with self.assertRaises(ValueError):
            service.change_storage_path(outside, action="connect")

    def test_csp_hardening_and_hash_pairing_link(self):
        """La CSP inclut object-src/base-uri/form-action et les liens de liaison supportent #pair=."""
        headers = {"Authorization": f"Bearer {self.secret_token}"}
        status, _, resp_headers = self._request("GET", "/api/data", headers=headers)
        self.assertEqual(status, 200)
        csp = resp_headers.get("Content-Security-Policy", "")
        self.assertIn("object-src 'none'", csp)
        self.assertIn("base-uri 'self'", csp)
        self.assertIn("form-action 'self'", csp)

        code = encode_pairing_code("https://demo.trycloudflare.com", "tok123", "PC")
        decoded_hash = decode_pairing_code(f"https://demo.trycloudflare.com/#pair={code}")
        self.assertIsNotNone(decoded_hash)
        self.assertEqual(decoded_hash["token"], "tok123")

    # ------------------------------------------------------------------------
    # 🔴 PASS-2 REGRESSION TESTS
    # ------------------------------------------------------------------------

    def _raw_http_status(self, method, raw_path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            hdrs = dict(headers or {})
            payload = None
            if body is not None:
                payload = json.dumps(body).encode("utf-8")
                hdrs.setdefault("Content-Type", "application/json")
            conn.request(method, raw_path, body=payload, headers=hdrs)
            resp = conn.getresponse()
            resp.read()
            return resp.status
        finally:
            conn.close()

    def test_multi_slash_path_auth_bypass_blocked(self):
        """Les chemins bruts avec doubles/multiples slashs (////api/salons/1/export, //api/data, ///api/data) doivent être rejetés en 400 (jamais 200)."""
        self.assertEqual(self._raw_http_status("GET", "////api/salons/1/export"), 400)
        self.assertEqual(self._raw_http_status("GET", "///api/salons/1/export"), 400)
        self.assertEqual(self._raw_http_status("GET", "//api/data"), 400)
        self.assertEqual(self._raw_http_status("GET", "/api//data"), 400)
        self.assertEqual(self._raw_http_status("POST", "////api/tasks", {"title": "Bypass"}), 400)
        self.assertEqual(self._raw_http_status("PUT", "//api/tasks/1", {"title": "Bypass"}), 400)
        self.assertEqual(self._raw_http_status("DELETE", "//api/tasks/1"), 400)
        self.assertEqual(self._raw_http_status("OPTIONS", "//api/data"), 400)

    def test_remote_salon_discord_test_and_webhook_stripping(self):
        """POST /api/salons/<id>/discord/test doit retourner 403 pour un client non-local et les webhooks sont ignorés sur création/édition distante."""
        remote_headers = {
            "Authorization": f"Bearer {self.secret_token}",
            "X-Forwarded-For": "203.0.113.10",
        }
        status_test, _, _ = self._request(
            "POST",
            "/api/salons/1/discord/test",
            {"webhook_url": "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789_ABCD"},
            headers=remote_headers,
        )
        self.assertEqual(status_test, 403)

        status_create, created, _ = self._request(
            "POST",
            "/api/salons",
            {
                "name": "Salon Distant Sécurisé",
                "discord_webhook_url": "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789_ABCD",
                "discord_enabled": 1,
                "discord_author_name": "Attacker",
            },
            headers=remote_headers,
        )
        self.assertEqual(status_create, 201)
        self.assertFalse(created.get("discord_webhook_configured"))
        self.assertEqual(created.get("discord_enabled"), 0)

    def test_head_host_check_and_api_auth(self):
        """HEAD doit appliquer _check_host (403), bloquer // (400) et exiger l'auth sur /api/* (401)."""
        self.assertEqual(self._raw_http_status("HEAD", "/", headers={"Host": "evil.attacker.com:4848"}), 403)
        self.assertEqual(self._raw_http_status("HEAD", "/api/data"), 401)
        self.assertEqual(self._raw_http_status("HEAD", "////api/salons/1/export"), 400)
        self.assertEqual(self._raw_http_status("HEAD", "//api/data"), 400)

    def test_cross_site_fetch_and_non_json_content_type_rejected(self):
        """Sec-Fetch-Site: cross-site (403) et Content-Type non-JSON sur POST avec corps (415) doivent être rejetés."""
        headers_xs = {
            "Authorization": f"Bearer {self.secret_token}",
            "Sec-Fetch-Site": "cross-site",
        }
        status_xs, _, _ = self._request("POST", "/api/tasks", {"title": "CSRF"}, headers=headers_xs)
        self.assertEqual(status_xs, 403)

        req = urllib.request.Request(
            f"{self.base_url}/api/tasks",
            data=b'{"title":"NoJsonCT"}',
            method="POST",
            headers={
                "Authorization": f"Bearer {self.secret_token}",
                "Content-Type": "text/plain",
            },
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req)
        self.assertEqual(ctx.exception.code, 415)
        ctx.exception.close()

    def test_import_backup_limits_and_unhashable_ids(self):
        """import_backup doit rejeter les dépassements de quotas et tolérer les id non-hashables."""
        service = TodoService(self.db_path)

        with self.assertRaises(ValueError):
            service.import_backup({"folders": [{"name": f"F{i}"} for i in range(201)], "tasks": [], "settings": {}})

        with self.assertRaises(ValueError):
            service.import_backup({"folders": [], "tasks": [{"title": f"T{i}"} for i in range(5001)], "settings": {}})

        with self.assertRaises(ValueError):
            service.import_backup({"folders": [], "tasks": [], "settings": {f"k{i}": "v" for i in range(101)}})

        # Unhashable id / folder_id ne doit pas lever TypeError
        res = service.import_backup({
            "folders": [{"id": ["bad"], "parent_id": {"bad": 1}, "name": "Dossier Safe"}],
            "tasks": [{"folder_id": ["bad"], "title": "Tâche Safe"}],
            "settings": {},
        }, mode="merge")
        self.assertIn("folders", res)


if __name__ == "__main__":
    unittest.main()
