"""
Couche d'accès et d'initialisation de la base de données SQLite.
Gère les tables, clés étrangères et migrations de schéma automatiques.
"""

import atexit
import os
import sqlite3
import tempfile
import threading
import weakref
from .config import DATA_DIR, DB_PATH, get_current_db_path, _secure_mkdir, _secure_chmod

_INITIALIZED_PATHS = set()
_INIT_LOCK = threading.Lock()
_LOCAL = threading.local()
_POOL_GEN = 0
_POOL_GEN_BY_PATH = {}
_IDLE_REGISTRY = {}  # real_path -> list of (weakref_thread, thread_conns_dict, raw_conn)
_MAX_IDLE_CONNS_PER_DB = 8
_TEMP_ROOT_NORM = os.path.normcase(os.path.realpath(tempfile.gettempdir()))


def _is_windows_temp_path(real_path):
    """Sur Windows, évite de garder un handle persistant ouvert sur les répertoires temporaires (WinError 32)."""
    if os.name != "nt":
        return False
    norm = os.path.normcase(real_path)
    return norm == _TEMP_ROOT_NORM or norm.startswith(_TEMP_ROOT_NORM + os.sep)


def _current_pool_gen(real_path):
    return (_POOL_GEN, _POOL_GEN_BY_PATH.get(real_path, 0))


class _PooledConnection:
    """Wrapper léger autour d'une connexion SQLite réutilisable par thread.
    .close() annule toute transaction en cours et remet la connexion en cache au lieu de la fermer."""

    __slots__ = ("_conn", "_closed", "_path", "_gen", "_poolable")

    def __init__(self, conn, real_path, gen, poolable=True):
        self._conn = conn
        self._closed = False
        self._path = real_path
        self._gen = gen
        self._poolable = poolable

    def close(self):
        if self._closed:
            return
        self._closed = True
        raw_conn = self._conn
        try:
            if raw_conn.in_transaction:
                raw_conn.rollback()
        except sqlite3.Error:
            try:
                raw_conn.close()
            except Exception:
                pass
            return

        if self._poolable:
            conns = getattr(_LOCAL, "conns", None)
            if conns is None:
                conns = {}
                _LOCAL.conns = conns
            stale_to_close = []
            cached_ok = False
            cur_thread_ref = weakref.ref(threading.current_thread())
            with _INIT_LOCK:
                entries = _IDLE_REGISTRY.get(self._path)
                if entries:
                    alive_entries = []
                    for t_ref, t_conns, r_conn in entries:
                        t_obj = t_ref()
                        if t_obj is None or not t_obj.is_alive():
                            if t_conns.get(self._path) is r_conn:
                                t_conns.pop(self._path, None)
                            stale_to_close.append(r_conn)
                        else:
                            alive_entries.append((t_ref, t_conns, r_conn))
                    if alive_entries:
                        _IDLE_REGISTRY[self._path] = alive_entries
                    else:
                        _IDLE_REGISTRY.pop(self._path, None)

                if (
                    self._path in _INITIALIZED_PATHS
                    and self._gen == _current_pool_gen(self._path)
                    and self._path not in conns
                ):
                    entries = _IDLE_REGISTRY.setdefault(self._path, [])
                    while len(entries) >= _MAX_IDLE_CONNS_PER_DB:
                        _, old_conns, old_conn = entries.pop(0)
                        if old_conns.get(self._path) is old_conn:
                            old_conns.pop(self._path, None)
                        stale_to_close.append(old_conn)
                    conns[self._path] = raw_conn
                    entries.append((cur_thread_ref, conns, raw_conn))
                    cached_ok = True

            for old_conn in stale_to_close:
                try:
                    old_conn.close()
                except Exception:
                    pass
            if cached_ok:
                return

        try:
            raw_conn.close()
        except Exception:
            pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type is None:
            self._conn.commit()
        else:
            try:
                self._conn.rollback()
            except sqlite3.Error:
                pass
        return False

    def __getattr__(self, name):
        return getattr(self._conn, name)


def _secure_db_files(target_path):
    """Applique des permissions 0o600 aux fichiers SQLite (principal + WAL/SHM) sur POSIX."""
    for candidate in (target_path, f"{target_path}-wal", f"{target_path}-shm", f"{target_path}-journal"):
        _secure_chmod(candidate, 0o600)


def close_thread_connections(path=None):
    """Ferme les connexions SQLite mises en cache (thread courant et pool inactif) et invalide l'initialisation."""
    global _POOL_GEN
    to_close = []
    with _INIT_LOCK:
        if path is None:
            _POOL_GEN += 1
            _INITIALIZED_PATHS.clear()
            for entries in _IDLE_REGISTRY.values():
                for _, thread_conns, raw_conn in entries:
                    thread_conns.clear()
                    to_close.append(raw_conn)
            _IDLE_REGISTRY.clear()
            conns = getattr(_LOCAL, "conns", None)
            if conns:
                to_close.extend(conns.values())
                conns.clear()
        else:
            real_path = os.path.realpath(path)
            _POOL_GEN_BY_PATH[real_path] = _POOL_GEN_BY_PATH.get(real_path, 0) + 1
            _INITIALIZED_PATHS.discard(real_path)
            for _, thread_conns, raw_conn in _IDLE_REGISTRY.pop(real_path, []):
                if thread_conns.get(real_path) is raw_conn:
                    thread_conns.pop(real_path, None)
                to_close.append(raw_conn)
            conns = getattr(_LOCAL, "conns", None)
            if conns:
                cached = conns.pop(real_path, None)
                if cached is not None:
                    to_close.append(cached)

    seen = set()
    for raw_conn in to_close:
        cid = id(raw_conn)
        if cid in seen:
            continue
        seen.add(cid)
        try:
            raw_conn.close()
        except Exception:
            pass


atexit.register(close_thread_connections)


def get_connection(db_path=None):
    """Retourne une connexion SQLite configurée (accès par nom de colonne, mode WAL, pool par thread)."""
    target_path = db_path or get_current_db_path()
    real_path = os.path.realpath(target_path)
    poolable = not _is_windows_temp_path(real_path)

    with _INIT_LOCK:
        is_initialized = real_path in _INITIALIZED_PATHS
        gen = _current_pool_gen(real_path)
        cached = None
        if is_initialized:
            conns = getattr(_LOCAL, "conns", None)
            if conns:
                cached = conns.pop(real_path, None)
                if cached is not None:
                    entries = _IDLE_REGISTRY.get(real_path)
                    if entries:
                        _IDLE_REGISTRY[real_path] = [
                            item for item in entries if item[2] is not cached
                        ]
                        if not _IDLE_REGISTRY[real_path]:
                            _IDLE_REGISTRY.pop(real_path, None)

    if cached is not None:
        return _PooledConnection(cached, real_path, gen, poolable=poolable)

    if is_initialized:
        conn = sqlite3.connect(target_path, timeout=30.0, check_same_thread=False)
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.row_factory = sqlite3.Row
        return _PooledConnection(conn, real_path, gen, poolable=poolable)

    parent_dir = os.path.dirname(target_path)
    if parent_dir:
        _secure_mkdir(parent_dir, 0o700)
    conn = sqlite3.connect(target_path, timeout=30.0, check_same_thread=False)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 30000")
    conn.row_factory = sqlite3.Row
    _secure_db_files(target_path)
    with _INIT_LOCK:
        _INITIALIZED_PATHS.add(real_path)
        gen = _current_pool_gen(real_path)
    return _PooledConnection(conn, real_path, gen, poolable=poolable)


def init_db(db_path=None):
    """Initialise le schéma de la base et applique les migrations si nécessaire."""
    target_path = db_path or get_current_db_path()
    close_thread_connections(target_path)
    parent_dir = os.path.dirname(target_path)
    if parent_dir:
        _secure_mkdir(parent_dir, 0o700)
    conn = get_connection(target_path)
    cursor = conn.cursor()

    # Table des salons / espaces partagés
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS salons (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uid TEXT DEFAULT '',
            name TEXT NOT NULL,
            icon TEXT DEFAULT 'folder',
            color TEXT DEFAULT '#4f46e5',
            description TEXT DEFAULT '',
            discord_webhook_url TEXT DEFAULT '',
            discord_enabled INTEGER DEFAULT 0,
            discord_author_name TEXT DEFAULT '',
            position INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)

    # Table des dossiers (supporte les sous-dossiers imbriqués via parent_id)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            salon_id INTEGER DEFAULT 1,
            parent_id INTEGER DEFAULT NULL,
            name TEXT NOT NULL,
            icon TEXT DEFAULT 'folder',
            color TEXT DEFAULT '#4f46e5',
            auto_reset_weekly INTEGER DEFAULT 0,
            last_reset_at TIMESTAMP DEFAULT NULL,
            bg_type TEXT DEFAULT 'default',
            bg_color1 TEXT DEFAULT '',
            bg_color2 TEXT DEFAULT '',
            bg_angle INTEGER DEFAULT 135,
            position INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (salon_id) REFERENCES salons (id) ON DELETE CASCADE,
            FOREIGN KEY (parent_id) REFERENCES folders (id) ON DELETE CASCADE
        )
    """)

    # Table des tâches
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_id INTEGER,
            title TEXT NOT NULL,
            completed BOOLEAN DEFAULT 0,
            has_progress INTEGER DEFAULT 0,
            progress INTEGER DEFAULT 0,
            priority TEXT DEFAULT 'normal',
            due_date TEXT DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            completed_at TIMESTAMP DEFAULT NULL,
            FOREIGN KEY (folder_id) REFERENCES folders (id) ON DELETE CASCADE
        )
    """)

    # Table des réglages globaux (thème, etc.)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        )
    """)

    # Migrations incrémentales pour les bases existantes
    cursor.execute("SELECT COUNT(*) FROM salons")
    if cursor.fetchone()[0] == 0:
        cursor.execute(
            """INSERT INTO salons (id, name, icon, color, description, position)
               VALUES (1, 'Personnel', 'user', '#4f46e5', 'Espace privé pour vos tâches personnelles', 0)"""
        )
        try:
            cursor.execute("SELECT key, value FROM settings WHERE key LIKE 'discord_%'")
            disc_rows = {r[0]: r[1] for r in cursor.fetchall()}
            if disc_rows.get("discord_webhook_url"):
                cursor.execute(
                    """UPDATE salons SET 
                       discord_webhook_url = ?, 
                       discord_enabled = ?, 
                       discord_author_name = ? 
                       WHERE id = 1""",
                    (
                        disc_rows.get("discord_webhook_url", ""),
                        int(disc_rows.get("discord_enabled", 0) or 0),
                        disc_rows.get("discord_author_name", "")
                    )
                )
        except Exception:
            pass

    cursor.execute("PRAGMA table_info(salons)")
    salon_cols = [r[1] for r in cursor.fetchall()]
    if "uid" not in salon_cols:
        cursor.execute("ALTER TABLE salons ADD COLUMN uid TEXT DEFAULT ''")
    cursor.execute("SELECT id, uid FROM salons")
    for s_row in cursor.fetchall():
        if not s_row["uid"]:
            import uuid
            new_uid = f"sal_{s_row['id']}_{uuid.uuid4().hex[:12]}"
            cursor.execute("UPDATE salons SET uid = ? WHERE id = ?", (new_uid, s_row["id"]))

    # Nettoyage préventif des doublons éventuels de salons créés lors d'imports répétitifs antérieurs
    cursor.execute("""
        SELECT LOWER(TRIM(name)) as lower_name, MIN(id) as keep_id, COUNT(*) as cnt
        FROM salons
        GROUP BY LOWER(TRIM(name))
        HAVING cnt > 1
    """)
    dup_groups = cursor.fetchall()
    for d_row in dup_groups:
        keep_id = d_row["keep_id"]
        lower_name = d_row["lower_name"]
        cursor.execute("SELECT id FROM salons WHERE LOWER(TRIM(name)) = ? AND id != ?", (lower_name, keep_id))
        dup_ids = [r[0] for r in cursor.fetchall()]
        for dup_id in dup_ids:
            cursor.execute("DELETE FROM tasks WHERE folder_id IN (SELECT id FROM folders WHERE salon_id = ?)", (dup_id,))
            cursor.execute("DELETE FROM folders WHERE salon_id = ?", (dup_id,))
            cursor.execute("DELETE FROM salons WHERE id = ?", (dup_id,))

    cursor.execute("PRAGMA table_info(folders)")
    folder_cols = [r[1] for r in cursor.fetchall()]
    if "salon_id" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN salon_id INTEGER DEFAULT 1")
    cursor.execute("UPDATE folders SET salon_id = 1 WHERE salon_id IS NULL OR salon_id <= 0")
    if "auto_reset_weekly" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN auto_reset_weekly INTEGER DEFAULT 0")
    if "last_reset_at" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN last_reset_at TIMESTAMP DEFAULT NULL")
        cursor.execute("UPDATE folders SET last_reset_at = CURRENT_TIMESTAMP WHERE last_reset_at IS NULL")
    if "bg_type" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN bg_type TEXT DEFAULT 'default'")
    if "bg_color1" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN bg_color1 TEXT DEFAULT ''")
    if "bg_color2" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN bg_color2 TEXT DEFAULT ''")
    if "bg_angle" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN bg_angle INTEGER DEFAULT 135")
    if "position" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN position INTEGER DEFAULT 0")
        cursor.execute("UPDATE folders SET position = id")
    if "parent_id" not in folder_cols:
        cursor.execute("ALTER TABLE folders ADD COLUMN parent_id INTEGER DEFAULT NULL")

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_folders_salon_id ON folders(salon_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_folders_weekly ON folders(auto_reset_weekly)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tasks_folder_id ON tasks(folder_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_tasks_completed_id ON tasks(completed, id DESC)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_salons_uid ON salons(uid)")

    cursor.execute("PRAGMA table_info(tasks)")
    task_cols = [r[1] for r in cursor.fetchall()]
    if "has_progress" not in task_cols:
        cursor.execute("ALTER TABLE tasks ADD COLUMN has_progress INTEGER DEFAULT 0")
    if "progress" not in task_cols:
        cursor.execute("ALTER TABLE tasks ADD COLUMN progress INTEGER DEFAULT 0")

    # Migration des anciens émojis vers les identifiants d'icônes vectorielles
    emoji_migrations = {
        "📋": "clipboard",
        "💼": "briefcase",
        "🌱": "leaf",
        "🏠": "home",
        "🛒": "shopping-cart",
        "🚀": "rocket",
        "🎓": "graduation-cap",
        "🎯": "target",
        "💡": "lightbulb",
        "⭐": "star",
        "❤️": "heart",
        "📁": "folder",
    }
    for em, ic in emoji_migrations.items():
        cursor.execute("UPDATE folders SET icon = ? WHERE icon = ?", (ic, em))
    cursor.execute("UPDATE folders SET name = 'Habitudes Hebdo' WHERE name LIKE 'Habitudes Hebdo%'")

    # Données d'exemple si premier démarrage
    cursor.execute("SELECT COUNT(*) FROM folders")
    if cursor.fetchone()[0] == 0:
        _seed_default_data(cursor)

    conn.commit()
    conn.close()
    _secure_db_files(target_path)


def _seed_default_data(cursor):
    """Insère quelques exemples de démarrage soignés mettant en valeur la case à cocher et la barre d'avancement."""
    cursor.execute(
        "INSERT INTO folders (salon_id, name, icon, color, auto_reset_weekly) VALUES (1, ?, ?, ?, 0)",
        ("Exemples & Découverte", "clipboard", "#6366f1")
    )
    demo_folder_id = cursor.lastrowid
    cursor.execute(
        "INSERT INTO folders (salon_id, name, icon, color, auto_reset_weekly) VALUES (1, ?, ?, ?, 0)",
        ("Travail & Projets", "briefcase", "#3b82f6")
    )
    cursor.execute(
        "INSERT INTO folders (salon_id, name, icon, color, auto_reset_weekly) VALUES (1, ?, ?, ?, 1)",
        ("Habitudes Hebdo", "leaf", "#10b981")
    )

    # 1. Tâche standard avec Case à cocher simple
    cursor.execute(
        "INSERT INTO tasks (folder_id, title, completed, has_progress, progress, priority) VALUES (?, ?, ?, ?, ?, ?)",
        (demo_folder_id, "☑️ Exemple Case à cocher : Cliquez sur la case à gauche pour la marquer comme faite", 0, 0, 0, "normal")
    )
    # 2. Tâche avec Barre d'avancement interactive (slider 0-100%, boutons +25%)
    cursor.execute(
        "INSERT INTO tasks (folder_id, title, completed, has_progress, progress, priority) VALUES (?, ?, ?, ?, ?, ?)",
        (demo_folder_id, "📊 Exemple Barre d'avancement : Glissez le curseur ou cliquez sur +25% (progression à 50%)", 0, 1, 50, "high")
    )
    # 3. Tâche terminée avec barre d'avancement à 100%
    cursor.execute(
        "INSERT INTO tasks (folder_id, title, completed, has_progress, progress, priority) VALUES (?, ?, ?, ?, ?, ?)",
        (demo_folder_id, "✅ Exemple Avancement 100% : Atteindre 100% coche et termine automatiquement la tâche", 1, 1, 100, "normal")
    )
    # 4. Tâche simple terminée (aspect barré)
    cursor.execute(
        "INSERT INTO tasks (folder_id, title, completed, has_progress, progress, priority) VALUES (?, ?, ?, ?, ?, ?)",
        (demo_folder_id, "🎯 Tâche simple accomplie : Les tâches cochées s'affichent grisées et barrées", 1, 0, 0, "low")
    )
