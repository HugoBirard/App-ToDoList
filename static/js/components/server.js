/**
 * Composant de gestion de la Liaison Multi-Utilisateurs & Multi-Appareils.
 * Gère :
 * - L'auto-appairage via lien direct /?pair=TDL1:...
 * - Le partage réseau 1-clic (LAN Wi-Fi + Tunnel HTTPS Internet + QR Code SVG + Révocation)
 * - La connexion 1-clic par Code TDL1:... ou URL + Token
 * - Les liaisons enregistrées (changement d'espace en 1 clic)
 * - Le heartbeat temps réel & la liste des appareils/utilisateurs connectés
 */

import {
  getApiBase,
  setApiBase,
  getApiToken,
  setApiToken,
  getDeviceName,
  setDeviceName,
  getSavedLinks,
  saveLinkProfile,
  removeLinkProfile,
  decodePairingCode,
  testServerConnection,
  fetchNetworkInfo,
  localApi,
  sendLinkHeartbeat
} from '../api.js';
import { renderQrCodeSvg } from './qrcode.js';
import { showNotificationDialog } from './modals.js';

let hostIsSharing = false;
let lastKnownDevices = [];
let lastSavedLinksSignature = null;
let lastDevicesSignature = null;
let heartbeatTimer = null;
let activeLoadDataCallback = null;

export function isHostSharing() {
  return hostIsSharing;
}

function isServerTabVisible() {
  const modal = document.getElementById('theme-modal');
  const pane = document.getElementById('tab-pane-server');
  return Boolean(modal && !modal.classList.contains('hidden') && pane && !pane.classList.contains('hidden'));
}

function isLocalBrowserHost() {
  const h = window.location.hostname;
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function copyText(text, btn) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = 'Copié !';
      setTimeout(() => { btn.textContent = prev; }, 1600);
    }
  } catch {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    document.body.removeChild(tmp);
  }
}

export function updateServerStatusUI(forceLists = false) {
  const currentBase = getApiBase();
  const currentToken = getApiToken();
  const badge = document.getElementById('server-connection-badge');
  const currentUrlText = document.getElementById('server-current-url-text');
  const remotePill = document.getElementById('remote-server-pill');
  const remotePillText = document.getElementById('remote-server-pill-text');
  const input = document.getElementById('remote-server-input');
  const tokenInput = document.getElementById('remote-server-token');

  if (currentToken && tokenInput && !tokenInput.value) {
    tokenInput.value = currentToken;
  }

  const onlineSuffix = lastKnownDevices.length > 1 ? ` · ${lastKnownDevices.length} connectés` : '';

  if (currentBase) {
    const saved = getSavedLinks().find(p => p.url === currentBase);
    const label = saved?.name || (() => {
      try { return new URL(currentBase).host; } catch { return currentBase; }
    })();

    if (badge) {
      badge.textContent = 'Lié à distance';
      badge.className = 'sync-badge shared';
    }
    if (currentUrlText) currentUrlText.textContent = `${label} (${currentBase})`;
    if (input && !input.value) input.value = currentBase;

    if (remotePill && remotePillText) {
      remotePillText.textContent = `Lié : ${label}${onlineSuffix}`;
      remotePill.classList.remove('hidden');
    }
  } else {
    if (badge) {
      badge.textContent = hostIsSharing ? 'Local · Partage actif' : 'Serveur Local (127.0.0.1)';
      badge.className = hostIsSharing ? 'sync-badge shared' : 'sync-badge local';
    }
    if (currentUrlText) {
      currentUrlText.textContent = hostIsSharing
        ? `Base locale partagée en direct${onlineSuffix}`
        : `${window.location.origin} (Base de données locale)`;
    }
    if (remotePill && remotePillText) {
      if (hostIsSharing) {
        remotePillText.textContent = `Partage actif${onlineSuffix}`;
        remotePill.classList.remove('hidden');
      } else {
        remotePill.classList.add('hidden');
      }
    }
  }

  renderSavedLinksList(forceLists);
}

function renderSavedLinksList(force = false) {
  if (!force && !isServerTabVisible()) return;
  const container = document.getElementById('link-saved-profiles-list');
  if (!container) return;

  const currentBase = getApiBase();
  const saved = getSavedLinks();
  const signature = JSON.stringify({ currentBase, saved });
  if (!force && signature === lastSavedLinksSignature) return;
  lastSavedLinksSignature = signature;

  container.innerHTML = '';

  // Toujours afficher "Ma ToDoList locale" en premier
  const localItem = document.createElement('div');
  localItem.className = `link-saved-item ${!currentBase ? 'active' : ''}`;
  localItem.innerHTML = `
    <div class="link-saved-info">
      <strong>Ma ToDoList locale</strong>
      <span>${escapeHtml(window.location.origin)}</span>
    </div>
    <div class="link-saved-actions">
      ${!currentBase
        ? '<span class="link-active-tag">Active</span>'
        : '<button type="button" class="btn btn-sm btn-secondary link-switch-local-btn">Basculer</button>'
      }
    </div>
  `;
  const switchLocalBtn = localItem.querySelector('.link-switch-local-btn');
  if (switchLocalBtn) {
    switchLocalBtn.onclick = async () => {
      setApiBase('');
      setApiToken('');
      updateServerStatusUI();
      if (activeLoadDataCallback) await activeLoadDataCallback();
    };
  }
  container.appendChild(localItem);

  saved.forEach(profile => {
    const isActive = currentBase === profile.url;
    const row = document.createElement('div');
    row.className = `link-saved-item ${isActive ? 'active' : ''}`;
    row.innerHTML = `
      <div class="link-saved-info">
        <strong>${escapeHtml(profile.name)}</strong>
        <span>${escapeHtml(profile.url)}</span>
      </div>
      <div class="link-saved-actions">
        ${isActive
          ? '<span class="link-active-tag">Active</span>'
          : '<button type="button" class="btn btn-sm btn-primary link-switch-btn">Connecter</button>'
        }
        <button type="button" class="btn btn-sm btn-secondary link-delete-btn" title="Supprimer de la liste">✕</button>
      </div>
    `;
    const switchBtn = row.querySelector('.link-switch-btn');
    if (switchBtn) {
      switchBtn.onclick = async () => {
        await connectToTarget(profile.url, profile.token, profile.name, false);
      };
    }
    const delBtn = row.querySelector('.link-delete-btn');
    if (delBtn) {
      delBtn.onclick = () => {
        removeLinkProfile(profile.url);
        renderSavedLinksList();
      };
    }
    container.appendChild(row);
  });
}

function renderDevicesList(devices, force = false) {
  lastKnownDevices = Array.isArray(devices) ? devices : [];
  if (!force && !isServerTabVisible()) return;
  const container = document.getElementById('link-devices-list');
  if (!container) return;

  const signature = JSON.stringify(lastKnownDevices);
  if (!force && signature === lastDevicesSignature) return;
  lastDevicesSignature = signature;

  if (lastKnownDevices.length === 0) {
    container.innerHTML = '<div class="link-device-empty">En attente de connexion d\'autres appareils...</div>';
    return;
  }

  container.innerHTML = lastKnownDevices.map(d => {
    const roleTag = d.is_host ? '<span class="link-role-badge host">Hôte</span>' : '<span class="link-role-badge">Lié</span>';
    const plat = d.platform ? ` · ${escapeHtml(d.platform)}` : '';
    const safeSeconds = Math.max(0, parseInt(d.seconds_ago, 10) || 0);
    const ago = safeSeconds <= 3 ? 'à l\'instant' : `il y a ${escapeHtml(String(safeSeconds))}s`;
    return `
      <div class="link-device-row">
        <span class="link-online-dot"></span>
        <div class="link-device-meta">
          <strong>${escapeHtml(d.name)}</strong> ${roleTag}
          <span>${escapeHtml(d.ip || 'local')}${plat} · ${ago}</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderHostStatus(status, forceLists = false) {
  if (!status) return;
  hostIsSharing = Boolean(status.sharing);

  const badge = document.getElementById('link-host-badge');
  const toggleBtn = document.getElementById('link-host-toggle-btn');
  const tunnelBtn = document.getElementById('link-tunnel-toggle-btn');
  const rotateBtn = document.getElementById('link-rotate-token-btn');
  const activePanel = document.getElementById('link-host-active-panel');
  const codeInput = document.getElementById('link-pairing-code-input');
  const linkInput = document.getElementById('link-pairing-link-input');
  const qrContainer = document.getElementById('link-qr-container');
  const badgesContainer = document.getElementById('link-network-badges');

  if (badge) {
    badge.textContent = hostIsSharing
      ? (status.tunnel_url ? 'Partage Internet (HTTPS)' : `Partage Wi-Fi (:${status.share_port})`)
      : 'Partage désactivé';
    badge.className = hostIsSharing ? 'sync-badge shared' : 'sync-badge local';
  }

  if (toggleBtn) {
    toggleBtn.textContent = hostIsSharing ? 'Arrêter le partage' : 'Activer le partage réseau';
    toggleBtn.className = hostIsSharing ? 'btn btn-secondary' : 'btn btn-primary';
  }

  if (tunnelBtn) {
    tunnelBtn.classList.toggle('hidden', !hostIsSharing);
    tunnelBtn.textContent = status.tunnel_url ? '🌐 Fermer tunnel Internet' : '🌐 Ouvrir accès Internet (HTTPS)';
  }

  if (rotateBtn) {
    rotateBtn.classList.toggle('hidden', !hostIsSharing);
  }

  if (activePanel) {
    activePanel.classList.toggle('hidden', !hostIsSharing);
  }

  if (hostIsSharing) {
    if (codeInput) codeInput.value = status.pairing_code || '';
    if (linkInput) linkInput.value = status.pairing_link || '';
    if (qrContainer && status.pairing_link) {
      qrContainer.innerHTML = renderQrCodeSvg(status.pairing_link, 168);
    }
    if (badgesContainer) {
      const pills = [];
      if (status.tunnel_url) {
        pills.push(`<span class="link-net-pill internet">🌐 Internet HTTPS : ${escapeHtml(status.tunnel_url)}</span>`);
      }
      if (status.tailscale_url) {
        pills.push(`<span class="link-net-pill tailscale">🔒 Tailscale : ${escapeHtml(status.tailscale_url)}</span>`);
      }
      (status.lan_urls || []).forEach(u => {
        pills.push(`<span class="link-net-pill lan">📶 Wi-Fi / LAN : ${escapeHtml(u)}</span>`);
      });
      badgesContainer.innerHTML = pills.join('');
    }
    renderDevicesList(status.devices || [], forceLists);
  }

  updateServerStatusUI(forceLists);
}

export async function refreshHostLinkStatus() {
  if (!isLocalBrowserHost()) {
    const hostCard = document.getElementById('link-host-card');
    if (hostCard) hostCard.classList.add('hidden');
    updateServerStatusUI(true);
    return null;
  }
  const status = await localApi('/api/link/host/status');
  if (status && typeof status.sharing === 'boolean') {
    renderHostStatus(status, true);
  } else {
    updateServerStatusUI(true);
  }
  return status;
}

function showFeedbackEl(id, msg, type) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.className = `discord-feedback ${type}`;
  el.classList.remove('hidden');
}

async function connectToTarget(url, token, name = '', showDialog = true) {
  const cleanUrl = (url || '').trim().replace(/\/+$/, '');
  const cleanToken = (token || '').trim();
  if (!cleanUrl) {
    showFeedbackEl('remote-server-feedback', 'Adresse du serveur manquante.', 'error');
    return false;
  }

  const testRes = await testServerConnection(cleanUrl, cleanToken);
  if (!testRes.success) {
    showFeedbackEl('remote-server-feedback', `❌ Connexion échouée : ${testRes.message}`, 'error');
    return false;
  }

  setApiBase(cleanUrl);
  setApiToken(cleanToken);
  saveLinkProfile({ url: cleanUrl, token: cleanToken, name });

  const input = document.getElementById('remote-server-input');
  const tokenInput = document.getElementById('remote-server-token');
  if (input) input.value = cleanUrl;
  if (tokenInput) tokenInput.value = cleanToken;

  updateServerStatusUI();
  showFeedbackEl(
    'remote-server-feedback',
    `✅ Lié avec succès ! (${testRes.foldersCount} dossier(s), ${testRes.tasksCount} tâche(s))`,
    'success'
  );

  await sendLinkHeartbeat();
  if (activeLoadDataCallback) await activeLoadDataCallback();

  if (showDialog) {
    showNotificationDialog(
      'ToDoList liée en direct',
      `Votre application est maintenant synchronisée en temps réel avec :\n${name || cleanUrl}`
    );
  }
  return true;
}

/**
 * Détecte un lien de liaison automatique /#pair=TDL1:... ou /?pair=TDL1:... à l'ouverture de l'app/navigateur.
 */
export async function handleAutoPairFromUrl(loadDataCallback) {
  activeLoadDataCallback = loadDataCallback || activeLoadDataCallback;
  const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  const searchParams = new URLSearchParams(window.location.search);
  const rawPair = hashParams.get('pair') || searchParams.get('pair');
  if (!rawPair) return false;

  // Nettoyer immédiatement le token de l'URL (hash et query)
  try {
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch { /* ignore */ }

  const decoded = decodePairingCode(rawPair);
  if (!decoded) {
    showNotificationDialog('Lien de liaison invalide', 'Le code de liaison dans le lien est invalide ou incomplet.');
    return false;
  }

  // Demander une confirmation explicite avant de connecter l'application à un serveur distant
  const confirmMsg = `Voulez-vous connecter ToDoList au serveur distant suivant ?\n\nNom : ${decoded.name || 'Inconnu'}\nURL : ${decoded.url}`;
  if (!window.confirm(confirmMsg)) {
    return false;
  }

  const targetUrl = decoded.url;
  const ok = await connectToTarget(targetUrl, decoded.token, decoded.name, true);
  return ok;
}

function startHeartbeatLoop() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);

  const tick = async () => {
    if (document.hidden) return;
    const isRemote = Boolean(getApiBase());
    if (!isRemote && !hostIsSharing) return;

    const res = await sendLinkHeartbeat();
    if (res && Array.isArray(res.devices)) {
      renderDevicesList(res.devices);
      updateServerStatusUI();
    }
  };

  heartbeatTimer = setInterval(tick, 6000);
  setTimeout(tick, 1200);
}

export function initServerUI(loadDataCallback) {
  activeLoadDataCallback = loadDataCallback;

  const input = document.getElementById('remote-server-input');
  const tokenInput = document.getElementById('remote-server-token');
  const testBtn = document.getElementById('remote-server-test-btn');
  const connectBtn = document.getElementById('remote-server-connect-btn');
  const disconnectBtn = document.getElementById('remote-server-disconnect-btn');
  const quickDisconnectBtn = document.getElementById('remote-server-pill-disconnect');

  const deviceNameInput = document.getElementById('link-device-name-input');
  const deviceNameSaveBtn = document.getElementById('link-device-name-save-btn');
  const hostToggleBtn = document.getElementById('link-host-toggle-btn');
  const tunnelToggleBtn = document.getElementById('link-tunnel-toggle-btn');
  const rotateTokenBtn = document.getElementById('link-rotate-token-btn');
  const copyCodeBtn = document.getElementById('link-copy-code-btn');
  const copyLinkBtn = document.getElementById('link-copy-link-btn');
  const pairInput = document.getElementById('link-pair-code-input');
  const pairConnectBtn = document.getElementById('link-pair-connect-btn');

  // 0. Identité de cet appareil
  if (deviceNameInput) {
    deviceNameInput.value = getDeviceName();
  }
  if (deviceNameSaveBtn && deviceNameInput) {
    deviceNameSaveBtn.onclick = async () => {
      const savedName = setDeviceName(deviceNameInput.value);
      deviceNameInput.value = savedName;
      if (isLocalBrowserHost()) {
        await localApi('/api/link/host/rename', 'POST', { host_name: savedName });
        await refreshHostLinkStatus();
      }
      await sendLinkHeartbeat();
      const orig = deviceNameSaveBtn.textContent;
      deviceNameSaveBtn.textContent = 'Enregistré !';
      setTimeout(() => { deviceNameSaveBtn.textContent = orig; }, 1400);
    };
  }

  // 1. Partage Hôte 1-clic
  if (hostToggleBtn) {
    hostToggleBtn.onclick = async () => {
      hostToggleBtn.disabled = true;
      try {
        if (hostIsSharing) {
          const st = await localApi('/api/link/host/stop', 'POST', {});
          renderHostStatus(st);
          showFeedbackEl('link-host-feedback', 'Partage réseau arrêté.', 'success');
        } else {
          const st = await localApi('/api/link/host/start', 'POST', {
            host_name: getDeviceName()
          });
          renderHostStatus(st);
          await sendLinkHeartbeat();
          await refreshHostLinkStatus();
          showFeedbackEl('link-host-feedback', '✅ Partage réseau actif ! Partagez le code ou scannez le QR Code.', 'success');
        }
      } finally {
        hostToggleBtn.disabled = false;
      }
    };
  }

  // 2. Tunnel Internet HTTPS 1-clic
  if (tunnelToggleBtn) {
    tunnelToggleBtn.onclick = async () => {
      const isCurrentlyOpen = tunnelToggleBtn.textContent.includes('Fermer');
      tunnelToggleBtn.disabled = true;
      const orig = tunnelToggleBtn.textContent;
      tunnelToggleBtn.textContent = isCurrentlyOpen ? 'Fermeture...' : 'Ouverture du tunnel HTTPS...';
      try {
        if (isCurrentlyOpen) {
          const st = await localApi('/api/link/host/tunnel/stop', 'POST', {});
          renderHostStatus(st);
          showFeedbackEl('link-host-feedback', 'Tunnel Internet HTTPS fermé (le Wi-Fi local reste actif).', 'success');
        } else {
          const res = await localApi('/api/link/host/tunnel/start', 'POST', {});
          if (res && res.ok) {
            renderHostStatus(res);
            showFeedbackEl('link-host-feedback', `🌐 Accès Internet HTTPS ouvert : ${res.tunnel_url}`, 'success');
          } else {
            const hint = res?.install_hint ? ` Installez-le via : ${res.install_hint}` : '';
            showFeedbackEl('link-host-feedback', `ℹ️ ${res?.error || 'Impossible d\'ouvrir le tunnel HTTPS.'}${hint}`, 'error');
            if (res?.status) renderHostStatus(res.status);
          }
        }
      } finally {
        tunnelToggleBtn.disabled = false;
        if (tunnelToggleBtn.textContent.includes('...')) tunnelToggleBtn.textContent = orig;
      }
    };
  }

  // 3. Rotation / Révocation de clé
  if (rotateTokenBtn) {
    rotateTokenBtn.onclick = async () => {
      rotateTokenBtn.disabled = true;
      try {
        const st = await localApi('/api/link/host/rotate-token', 'POST', {});
        renderHostStatus(st);
        showFeedbackEl('link-host-feedback', '🔄 Nouvelle clé générée ! Les anciens appareils devront utiliser le nouveau code.', 'success');
      } finally {
        rotateTokenBtn.disabled = false;
      }
    };
  }

  // 4. Copie rapide code & lien
  if (copyCodeBtn) {
    copyCodeBtn.onclick = () => {
      const val = document.getElementById('link-pairing-code-input')?.value || '';
      copyText(val, copyCodeBtn);
    };
  }
  if (copyLinkBtn) {
    copyLinkBtn.onclick = () => {
      const val = document.getElementById('link-pairing-link-input')?.value || '';
      copyText(val, copyLinkBtn);
    };
  }

  // 5. Rejoindre par Code TDL1:... ou lien direct (1 clic)
  if (pairConnectBtn && pairInput) {
    pairConnectBtn.onclick = async () => {
      const raw = (pairInput.value || '').trim();
      if (!raw) {
        showFeedbackEl('remote-server-feedback', 'Collez un code de liaison TDL1:... ou un lien partagé.', 'error');
        return;
      }
      const decoded = decodePairingCode(raw);
      if (!decoded) {
        // Permettre aussi de coller directement une URL http(s)://...
        if (raw.startsWith('http://') || raw.startsWith('https://')) {
          if (input) input.value = raw;
          showFeedbackEl('remote-server-feedback', 'URL détectée. Si un jeton est requis, ouvrez « Connexion manuelle avancée ».', 'error');
          return;
        }
        showFeedbackEl('remote-server-feedback', 'Code de liaison invalide (doit commencer par TDL1: ou contenir ?pair=TDL1:...).', 'error');
        return;
      }
      pairConnectBtn.disabled = true;
      pairConnectBtn.textContent = 'Connexion...';
      try {
        const ok = await connectToTarget(decoded.url, decoded.token, decoded.name, true);
        if (ok) pairInput.value = '';
      } finally {
        pairConnectBtn.disabled = false;
        pairConnectBtn.textContent = 'Lier en 1 clic';
      }
    };
  }

  // 6. Mode manuel avancé : Tester / Connecter / Déconnecter
  if (testBtn) {
    testBtn.onclick = async () => {
      const targetUrl = (input?.value || '').trim();
      const token = (tokenInput?.value || '').trim();
      if (!targetUrl) {
        showFeedbackEl('remote-server-feedback', 'Veuillez renseigner l\'URL du serveur distant.', 'error');
        return;
      }
      const origText = testBtn.textContent;
      testBtn.disabled = true;
      testBtn.textContent = 'Test...';
      const res = await testServerConnection(targetUrl, token);
      testBtn.disabled = false;
      testBtn.textContent = origText;

      if (res.success) {
        showFeedbackEl('remote-server-feedback', `✅ Connexion réussie ! (${res.foldersCount} dossier(s), ${res.tasksCount} tâche(s))`, 'success');
      } else {
        showFeedbackEl('remote-server-feedback', `❌ Impossible de joindre le serveur : ${res.message}`, 'error');
      }
    };
  }

  if (connectBtn) {
    connectBtn.onclick = async () => {
      const targetUrl = (input?.value || '').trim();
      const token = (tokenInput?.value || '').trim();
      connectBtn.disabled = true;
      await connectToTarget(targetUrl, token, '', true);
      connectBtn.disabled = false;
    };
  }

  const handleDisconnect = async () => {
    if (!getApiBase() && hostIsSharing) {
      // Si la pilule header est cliquée en mode "Partage actif", ouvrir l'onglet serveur ou arrêter
      const st = await localApi('/api/link/host/stop', 'POST', {});
      renderHostStatus(st);
      return;
    }
    setApiBase('');
    setApiToken('');
    if (input) input.value = '';
    if (tokenInput) tokenInput.value = '';
    updateServerStatusUI();
    showFeedbackEl('remote-server-feedback', 'Mode local restauré.', 'success');
    if (loadDataCallback) await loadDataCallback();
    showNotificationDialog(
      'Mode Local Activé',
      'Votre application utilise à nouveau sa base de données locale autonome.'
    );
  };

  if (disconnectBtn) disconnectBtn.onclick = handleDisconnect;
  if (quickDisconnectBtn) quickDisconnectBtn.onclick = handleDisconnect;

  loadLanAddresses();
  refreshHostLinkStatus();
  updateServerStatusUI();
  startHeartbeatLoop();
}

async function loadLanAddresses() {
  const container = document.getElementById('server-lan-urls-container');
  if (!container || !isLocalBrowserHost()) return;

  try {
    const netInfo = await fetchNetworkInfo();
    if (netInfo && netInfo.network_urls && netInfo.network_urls.length > 0) {
      container.innerHTML = '';
      netInfo.network_urls.forEach(url => {
        const item = document.createElement('div');
        item.className = 'server-lan-item';

        const span = document.createElement('span');
        span.textContent = url;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-sm btn-secondary';
        copyBtn.textContent = 'Copier';
        copyBtn.onclick = () => copyText(url, copyBtn);

        item.appendChild(span);
        item.appendChild(copyBtn);
        container.appendChild(item);
      });
    }
  } catch { /* ignore */ }
}
