/**
 * Module Client API REST & Identité / Liaisons Multi-Appareils.
 * Fournit une interface unifiée pour communiquer avec le backend local ou un serveur distant.
 */

let customApiBase = localStorage.getItem('todolist_remote_server') || '';
let customApiToken = localStorage.getItem('todolist_remote_token') || '';

const SAVED_LINKS_KEY = 'todolist_saved_links_v1';
const DEVICE_ID_KEY = 'todolist_device_id';
const DEVICE_NAME_KEY = 'todolist_device_name';

export function getApiBase() {
  return customApiBase;
}

export function setApiBase(url) {
  customApiBase = (url || '').trim().replace(/\/+$/, '');
  if (customApiBase) {
    localStorage.setItem('todolist_remote_server', customApiBase);
  } else {
    localStorage.removeItem('todolist_remote_server');
  }
}

export function getApiToken() {
  return customApiToken;
}

export function setApiToken(token) {
  customApiToken = (token || '').trim();
  if (customApiToken) {
    localStorage.setItem('todolist_remote_token', customApiToken);
  } else {
    localStorage.removeItem('todolist_remote_token');
  }
}

/**
 * Identifiant unique et nom lisible de cet appareil/utilisateur.
 */
export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    id = `dev-${rand.slice(0, 16)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function getDevicePlatform() {
  const ua = (navigator.userAgent || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'iOS';
  if (/android/.test(ua)) return 'Android';
  if (/windows/.test(ua)) return 'Windows';
  if (/mac os x|macintosh/.test(ua)) return 'macOS';
  if (/linux/.test(ua)) return 'Linux';
  return 'Navigateur';
}

export function getDeviceName() {
  const saved = (localStorage.getItem(DEVICE_NAME_KEY) || '').trim();
  if (saved) return saved;
  return `Appareil ${getDevicePlatform()}`;
}

export function setDeviceName(name) {
  const clean = (name || '').trim().slice(0, 48);
  if (clean) {
    localStorage.setItem(DEVICE_NAME_KEY, clean);
  } else {
    localStorage.removeItem(DEVICE_NAME_KEY);
  }
  return getDeviceName();
}

/**
 * Gestion des liaisons enregistrées (changement de ToDoList en 1 clic).
 */
export function getSavedLinks() {
  try {
    const raw = localStorage.getItem(SAVED_LINKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLinkProfile({ url, token = '', name = '' }) {
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return getSavedLinks();
  const list = getSavedLinks().filter(item => item.url !== cleanUrl);
  let fallbackName = cleanUrl;
  try {
    fallbackName = new URL(cleanUrl).host;
  } catch { /* ignore */ }
  list.unshift({
    url: cleanUrl,
    token: (token || '').trim(),
    name: (name || '').trim().slice(0, 48) || fallbackName,
    lastUsed: Date.now()
  });
  const trimmed = list.slice(0, 12);
  localStorage.setItem(SAVED_LINKS_KEY, JSON.stringify(trimmed));
  return trimmed;
}

export function removeLinkProfile(url) {
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  const list = getSavedLinks().filter(item => item.url !== cleanUrl);
  localStorage.setItem(SAVED_LINKS_KEY, JSON.stringify(list));
  return list;
}

/**
 * Décode un code de liaison TDL1:... ou un lien contenant #pair=TDL1:... ou ?pair=TDL1:...
 */
export function decodePairingCode(rawInput) {
  if (typeof rawInput !== 'string') return null;
  let text = rawInput.trim();
  if (!text) return null;

  if (text.includes('pair=')) {
    try {
      const parsed = new URL((text.startsWith('?') || text.startsWith('#')) ? `http://local/${text}` : text);
      let pairParam = null;
      if (parsed.hash) {
        const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
        pairParam = hashParams.get('pair');
      }
      if (!pairParam) {
        pairParam = parsed.searchParams.get('pair');
      }
      if (pairParam) text = pairParam.trim();
    } catch {
      const m = text.match(/[#?&]pair=([^&#\s]+)/);
      if (m) text = decodeURIComponent(m[1]).trim();
    }
  }

  if (!text.startsWith('TDL1:')) return null;
  const b64url = text.slice(5).trim();
  if (!b64url) return null;

  try {
    let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const jsonStr = new TextDecoder().decode(bytes);
    const data = JSON.parse(jsonStr);
    if (!data || typeof data !== 'object' || !data.u) return null;
    const parsedUrl = new URL(String(data.u).trim());
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
    return {
      version: Number(data.v) || 1,
      url: String(data.u).trim().replace(/\/+$/, ''),
      token: String(data.t || '').trim(),
      name: String(data.n || parsedUrl.host).trim().slice(0, 64)
    };
  } catch {
    return null;
  }
}

export async function testServerConnection(url, token = null) {
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return { success: false, message: 'URL manquante' };
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const headers = { 'Content-Type': 'application/json' };
    const effectiveToken = (token !== null ? token : getApiToken()).trim();
    if (effectiveToken) {
      headers['Authorization'] = `Bearer ${effectiveToken}`;
    }

    const res = await fetch(`${cleanUrl}/api/data`, {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (res.status === 401) {
      return { success: false, message: 'Non autorisé : jeton d\'accès requis ou invalide.' };
    }
    if (!res.ok) throw new Error(`Code HTTP ${res.status}`);
    const data = await res.json();
    return {
      success: true,
      foldersCount: data.folders?.length || 0,
      tasksCount: data.tasks?.length || 0
    };
  } catch (err) {
    return { success: false, message: err.name === 'AbortError' ? 'Délai d\'attente dépassé (timeout 6s)' : err.message };
  }
}

export async function fetchNetworkInfo() {
  return await localApi('/api/network/info');
}

/**
 * Requête toujours envoyée à l'instance locale de l'application (pour contrôler le partage hôte).
 */
export async function localApi(endpoint, method = 'GET', data = null) {
  try {
    const options = {
      method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (data !== null && data !== undefined) {
      options.body = JSON.stringify(data);
    }
    const res = await fetch(endpoint, options);
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return json || { ok: false, error: `HTTP ${res.status}` };
    }
    return json;
  } catch (err) {
    console.error(`[Local API Error] ${method} ${endpoint}:`, err);
    return null;
  }
}

export async function api(endpoint, method = 'GET', data = null) {
  try {
    const base = getApiBase();
    let targetUrl = endpoint;
    if (base && endpoint.startsWith('/api')) {
      targetUrl = `${base}${endpoint}`;
    }

    const headers = { 'Content-Type': 'application/json' };
    const token = getApiToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const options = {
      method,
      headers
    };
    if (data) options.body = JSON.stringify(data);
    const res = await fetch(targetUrl, options);
    if (!res.ok) throw new Error(`HTTP error ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error(`[API Error] ${method} ${endpoint}:`, err);
    return null;
  }
}

export async function sendLinkHeartbeat() {
  return await api('/api/link/heartbeat', 'POST', {
    client_id: getDeviceId(),
    device_name: getDeviceName(),
    platform: getDevicePlatform()
  });
}

export async function fetchInitialData() {
  return await api('/api/data');
}
