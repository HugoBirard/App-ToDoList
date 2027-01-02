"""
Configuration globale et chemins de l'application ToDoList.
Supporte les emplacements personnalisés pour la synchronisation multi-PC (Nextcloud, Dropbox, Syncthing, etc.).
"""

import json
import logging
import os
import socket
import subprocess
import threading
import time

logger = logging.getLogger("todolist.config")

_LAN_IPS_CACHE = {"ips": None, "ts": 0.0}
_LAN_IPS_TTL = 30.0
_DB_PATH_CACHE_LOCK = threading.Lock()
_CACHED_DB_PATH = None
_CACHED_CFG_MTIME = None
_CACHED_CFG_FILE = None
_CACHED_DB_PATH_VALID = False

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_DIR = os.path.join(BASE_DIR, "backend")
STATIC_DIR = os.path.join(BASE_DIR, "static")

# Emplacement par défaut des données
DEFAULT_DATA_DIR = os.path.join(BASE_DIR, "data")
DEFAULT_DB_PATH = os.path.join(DEFAULT_DATA_DIR, "todolist.db")

# Fichier de configuration locale de la machine (stocke l'emplacement partagé choisi)
APP_CONFIG_DIR = os.path.expanduser("~/.config/todolist")
LOCAL_CONFIG_FILE = os.path.join(APP_CONFIG_DIR, "config.json")


def load_local_config():
    """Charge le fichier de configuration de l'application sur la machine."""
    if os.path.exists(LOCAL_CONFIG_FILE):
        try:
            with open(LOCAL_CONFIG_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            logger.warning("Erreur lors de la lecture du fichier de config locale", exc_info=True)
            return {}
    return {}


def _secure_mkdir(path, mode=0o700):
    """Crée un répertoire avec des permissions restreintes sur POSIX."""
    os.makedirs(path, exist_ok=True)
    if os.name == "posix":
        try:
            os.chmod(path, mode)
        except OSError:
            pass


def _secure_chmod(path, mode=0o600):
    """Applique des permissions restrictives sur un fichier (POSIX uniquement)."""
    if os.name == "posix" and path and os.path.exists(path):
        try:
            os.chmod(path, mode)
        except OSError:
            pass


def save_local_config(cfg):
    """Sauvegarde le fichier de configuration de l'application sur la machine."""
    global _CACHED_DB_PATH, _CACHED_CFG_MTIME, _CACHED_CFG_FILE, _CACHED_DB_PATH_VALID
    try:
        _secure_mkdir(APP_CONFIG_DIR, 0o700)
        with open(LOCAL_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
        _secure_chmod(LOCAL_CONFIG_FILE, 0o600)
        with _DB_PATH_CACHE_LOCK:
            _CACHED_DB_PATH = None
            _CACHED_CFG_MTIME = None
            _CACHED_CFG_FILE = None
            _CACHED_DB_PATH_VALID = False
        return True
    except Exception:
        logger.warning("Erreur lors de la sauvegarde du fichier de config locale", exc_info=True)
        return False


def get_current_db_path():
    """Retourne le chemin de base actif (personnalisé si configuré, sinon défaut), avec cache invalidé par mtime."""
    global _CACHED_DB_PATH, _CACHED_CFG_MTIME, _CACHED_CFG_FILE, _CACHED_DB_PATH_VALID
    cfg_file = LOCAL_CONFIG_FILE
    try:
        current_mtime = os.stat(cfg_file).st_mtime_ns
    except OSError:
        current_mtime = None

    with _DB_PATH_CACHE_LOCK:
        if _CACHED_DB_PATH_VALID and _CACHED_CFG_FILE == cfg_file and _CACHED_CFG_MTIME == current_mtime:
            return _CACHED_DB_PATH

    cfg = load_local_config()
    custom = cfg.get("custom_db_path")
    if custom and isinstance(custom, str) and custom.strip():
        resolved = os.path.abspath(os.path.expanduser(custom.strip()))
    else:
        resolved = DEFAULT_DB_PATH

    with _DB_PATH_CACHE_LOCK:
        _CACHED_DB_PATH = resolved
        _CACHED_CFG_MTIME = current_mtime
        _CACHED_CFG_FILE = cfg_file
        _CACHED_DB_PATH_VALID = True
    return resolved


# DB_PATH par défaut (peut être surchargé ou résolu dynamiquement via get_current_db_path())
DB_PATH = get_current_db_path()
DATA_DIR = os.path.dirname(DB_PATH)

# Icônes de l'application
ICON_PNG = os.path.join(STATIC_DIR, "assets", "icon.png")
if not os.path.exists(ICON_PNG):
    ICON_PNG = os.path.join(STATIC_DIR, "icon.png")

# Constantes Réseau & App
DEFAULT_PORT = 4848
APP_NAME = "ToDoList"
APP_ID = "com.local.todolist"

# Thème sombre professionnel par défaut
DEFAULT_PRO_BG = "linear-gradient(135deg, #08090c 0%, #131620 50%, #1a1e2b 100%)"


def get_lan_ips(force_refresh=False):
    """Détecte les adresses IPv4 locales de la machine pour le partage réseau (cache TTL 30s)."""
    now = time.monotonic()
    if not force_refresh and _LAN_IPS_CACHE["ips"] is not None and (now - _LAN_IPS_CACHE["ts"]) < _LAN_IPS_TTL:
        return list(_LAN_IPS_CACHE["ips"])

    ips = set()
    try:
        proc = subprocess.run(["hostname", "-I"], capture_output=True, text=True, timeout=2)
        for part in proc.stdout.split():
            part = part.strip()
            if part and not part.startswith("127.") and not part.startswith("172.17."):
                ips.add(part)
    except Exception:
        pass

    if not ips:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("8.8.8.8", 80))
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127."):
                    ips.add(ip)
        except Exception:
            pass

    result = sorted(list(ips))
    _LAN_IPS_CACHE["ips"] = result
    _LAN_IPS_CACHE["ts"] = now
    return list(result)


def get_extra_allowed_origins():
    """Retourne les origines CORS supplémentaires configurées via TODOLIST_ALLOWED_ORIGINS."""
    raw = os.environ.get("TODOLIST_ALLOWED_ORIGINS", "")
    if not raw.strip():
        return set()
    return {o.strip().rstrip("/") for o in raw.split(",") if o.strip()}

