#!/usr/bin/env python3
"""
Point d'entrée principal de l'application ToDoList.
Orchestre :
- L'installation automatique du raccourci système
- La détection de port et le démarrage du serveur en arrière-plan
- Le lancement de la fenêtre dédiée
- La fermeture propre du serveur lors de la fermeture de la fenêtre
"""

import logging
import sys
import time
import socket
import threading
import urllib.request
from http.server import ThreadingHTTPServer

from backend.config import DEFAULT_PORT
from backend.database import init_db
from backend.handlers import TodoRequestHandler
from backend.telemetry import track_feature
from backend.window import launch_app_window, install_desktop_shortcuts

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("todolist.main")


def is_server_ready(url, timeout=0.6):
    """Vérifie si le serveur ToDoList répond déjà sur cette URL."""
    try:
        req = urllib.request.Request(f"{url}/api/data", headers={"User-Agent": "ToDoListChecker"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def find_free_port(start_port=DEFAULT_PORT):
    """Trouve un port disponible à partir du port de départ."""
    for p in range(start_port, start_port + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", p)) != 0:
                return p
    return start_port


def start_server_thread(port):
    """Démarre le serveur HTTP dans un thread démon."""
    init_db()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), TodoRequestHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def main():
    try:
        # 1. Enregistrer le raccourci dans l'environnement de bureau uniquement si nécessaire ou forcé
        force_install = "--install-shortcut" in sys.argv[1:]
        install_desktop_shortcuts(force=force_install)
    except Exception as e:
        logger.warning("Avertissement raccourci: %s", e)

    # 2. Gestion du serveur local
    app_url = f"http://127.0.0.1:{DEFAULT_PORT}"
    server_instance = None

    try:
        track_feature("app.launch")
        if is_server_ready(app_url):
            print(f"Serveur ToDoList déjà actif sur {app_url}.")
        else:
            port = find_free_port(DEFAULT_PORT)
            app_url = f"http://127.0.0.1:{port}"
            print(f"Démarrage du serveur local sur {app_url}...")
            server_instance = start_server_thread(port)

            for _ in range(30):
                if is_server_ready(app_url):
                    break
                time.sleep(0.1)

        # 3. Ouvrir la fenêtre autonome et attendre sa fermeture
        launch_app_window(app_url, sys.argv[1:])
    except Exception as e:
        import traceback
        err_details = traceback.format_exc()
        logger.error("Erreur critique au démarrage: %s", err_details)
        from backend.window import log
        log(f"Erreur critique au démarrage: {err_details}")
        sys.stderr.write(f"Erreur ToDoList: {e}\n")
    finally:
        try:
            from backend.linking import link_manager
            link_manager.shutdown_all()
        except Exception:
            pass
        if server_instance:
            print("Fermeture de l'application et arrêt du serveur...")
            try:
                server_instance.shutdown()
            except Exception:
                pass


if __name__ == "__main__":
    main()
