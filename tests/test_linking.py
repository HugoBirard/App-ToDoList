"""
Tests unitaires et d'intégration pour le système de liaison Multi-Utilisateurs / Multi-Appareils.
Vérifie :
- Encodage / décodage des codes TDL1:... et des liens ?pair=...
- Démarrage / arrêt 1-clic du serveur de partage authentifié
- Authentification Bearer HMAC stricte (401 sans jeton / mauvais jeton, 200 avec jeton)
- Protection LOCAL_ONLY_ROUTES sur le serveur partagé (403 même depuis 127.0.0.1 / proxy tunnel)
- Révocation / rotation de clé en direct
- Heartbeat multi-appareils et synchronisation réelle des tâches entre hôte et appareil lié
"""

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from backend.database import init_db
from backend.handlers import TodoRequestHandler
from backend.linking import (
    LinkManager,
    decode_pairing_code,
    encode_pairing_code,
    link_manager,
)


def _http_json(url, method="GET", body=None, headers=None):
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"raw": raw}
        return e.code, payload


class TestPairingCodes(unittest.TestCase):
    def test_encode_decode_roundtrip(self):
        code = encode_pairing_code("http://192.168.1.20:4849/", "secret-token-123", "Hugo · PC")
        self.assertTrue(code.startswith("TDL1:"))
        decoded = decode_pairing_code(code)
        self.assertIsNotNone(decoded)
        self.assertEqual(decoded["url"], "http://192.168.1.20:4849")
        self.assertEqual(decoded["token"], "secret-token-123")
        self.assertEqual(decoded["name"], "Hugo · PC")

    def test_decode_full_pairing_link(self):
        code = encode_pairing_code("https://demo-app.trycloudflare.com", "tok_xyz", "Équipe")
        link = f"https://demo-app.trycloudflare.com/?pair={code}"
        decoded = decode_pairing_code(link)
        self.assertIsNotNone(decoded)
        self.assertEqual(decoded["url"], "https://demo-app.trycloudflare.com")
        self.assertEqual(decoded["token"], "tok_xyz")
        self.assertEqual(decoded["name"], "Équipe")

    def test_reject_invalid_or_dangerous_codes(self):
        self.assertIsNone(decode_pairing_code(""))
        self.assertIsNone(decode_pairing_code("INVALID:abc"))
        self.assertIsNone(decode_pairing_code("TDL1:not-valid-base64!!!"))
        with self.assertRaises(ValueError):
            encode_pairing_code("javascript:alert(1)", "tok")
        with self.assertRaises(ValueError):
            encode_pairing_code("ftp://example.com", "tok")


class TestLinkingServerIntegration(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_link.db")
        init_db(self.db_path)

        # Isoler la config du link_manager global dans un fichier temporaire
        self._orig_cfg_file = link_manager.config_file
        self._orig_cfg = dict(link_manager._config)
        link_manager.stop_sharing()
        link_manager.config_file = os.path.join(self.tmpdir.name, "link_config.json")
        link_manager._config = link_manager._load_config()
        link_manager._devices.clear()

        class LocalHostHandler(TodoRequestHandler):
            pass

        LocalHostHandler.db_path = self.db_path
        LocalHostHandler.api_token = None
        LocalHostHandler.is_shared_link_server = False

        self.local_server = ThreadingHTTPServer(("127.0.0.1", 0), LocalHostHandler)
        self.local_port = self.local_server.server_address[1]
        self.local_base = f"http://127.0.0.1:{self.local_port}"
        self.local_thread = threading.Thread(target=self.local_server.serve_forever, daemon=True)
        self.local_thread.start()

    def tearDown(self):
        link_manager.stop_sharing()
        self.local_server.shutdown()
        self.local_server.server_close()
        link_manager.config_file = self._orig_cfg_file
        link_manager._config = self._orig_cfg
        link_manager._devices.clear()
        self.tmpdir.cleanup()

    def test_full_linking_lifecycle_auth_security_and_sync(self):
        # 1. État initial : partage désactivé
        st_code, st = _http_json(f"{self.local_base}/api/link/host/status")
        self.assertEqual(st_code, 200)
        self.assertFalse(st["sharing"])

        # 2. Activer le partage en 1 clic
        code, started = _http_json(
            f"{self.local_base}/api/link/host/start",
            method="POST",
            body={"host_name": "Hugo · PC Principal"},
        )
        self.assertEqual(code, 200)
        self.assertTrue(started["sharing"])
        self.assertTrue(started["pairing_code"].startswith("TDL1:"))
        self.assertTrue(started["token"])

        share_port = started["share_port"]
        share_base = f"http://127.0.0.1:{share_port}"
        token = started["token"]

        # 3. Sans jeton -> 401
        c_unauth, _ = _http_json(f"{share_base}/api/data")
        self.assertEqual(c_unauth, 401)

        # 4. Mauvais jeton -> 401
        c_bad, _ = _http_json(
            f"{share_base}/api/data",
            headers={"Authorization": "Bearer wrong-token"},
        )
        self.assertEqual(c_bad, 401)

        # 5. Bon jeton -> 200
        auth_headers = {"Authorization": f"Bearer {token}"}
        c_ok, data = _http_json(f"{share_base}/api/data", headers=auth_headers)
        self.assertEqual(c_ok, 200)
        self.assertIn("tasks", data)

        # 6. Sécurité tunnel/proxy : même depuis 127.0.0.1 avec le bon jeton,
        # les routes LOCAL_ONLY_ROUTES doivent être interdites (403) sur le serveur partagé !
        c_forbid1, _ = _http_json(
            f"{share_base}/api/link/host/stop",
            method="POST",
            body={},
            headers=auth_headers,
        )
        self.assertEqual(c_forbid1, 403)

        c_forbid2, _ = _http_json(
            f"{share_base}/api/link/host/rotate-token",
            method="POST",
            body={},
            headers=auth_headers,
        )
        self.assertEqual(c_forbid2, 403)

        c_forbid3, _ = _http_json(
            f"{share_base}/api/storage/change-path",
            method="POST",
            body={"path": "/tmp/evil.db"},
            headers=auth_headers,
        )
        self.assertEqual(c_forbid3, 403)

        # 7. Synchronisation réelle entre un appareil lié et l'hôte
        c_create, created_task = _http_json(
            f"{share_base}/api/tasks",
            method="POST",
            body={"title": "Tâche créée depuis le téléphone"},
            headers=auth_headers,
        )
        self.assertEqual(c_create, 201)
        self.assertEqual(created_task["title"], "Tâche créée depuis le téléphone")

        # Vérifier que l'hôte local la voit immédiatement
        _, local_data = _http_json(f"{self.local_base}/api/data")
        titles = [t["title"] for t in local_data["tasks"]]
        self.assertIn("Tâche créée depuis le téléphone", titles)

        # 8. Heartbeat multi-utilisateurs / multi-appareils
        _http_json(
            f"{self.local_base}/api/link/heartbeat",
            method="POST",
            body={"client_id": "host-1", "device_name": "Hugo · PC", "platform": "Windows"},
        )
        c_hb, hb_res = _http_json(
            f"{share_base}/api/link/heartbeat",
            method="POST",
            body={"client_id": "phone-1", "device_name": "iPhone Hugo", "platform": "iOS"},
            headers=auth_headers,
        )
        self.assertEqual(c_hb, 200)
        self.assertTrue(hb_res["ok"])
        device_names = [d["name"] for d in hb_res["devices"]]
        self.assertIn("Hugo · PC", device_names)
        self.assertIn("iPhone Hugo", device_names)

        # 9. Rotation / révocation de clé : l'ancien jeton est immédiatement bloqué
        c_rot, rotated = _http_json(
            f"{self.local_base}/api/link/host/rotate-token",
            method="POST",
            body={},
        )
        self.assertEqual(c_rot, 200)
        new_token = rotated["token"]
        self.assertNotEqual(new_token, token)

        c_old, _ = _http_json(f"{share_base}/api/data", headers=auth_headers)
        self.assertEqual(c_old, 401)

        c_new, _ = _http_json(
            f"{share_base}/api/data",
            headers={"Authorization": f"Bearer {new_token}"},
        )
        self.assertEqual(c_new, 200)

        # 10. Arrêt du partage
        c_stop, stopped = _http_json(
            f"{self.local_base}/api/link/host/stop",
            method="POST",
            body={},
        )
        self.assertEqual(c_stop, 200)
        self.assertFalse(stopped["sharing"])


if __name__ == "__main__":
    unittest.main()
