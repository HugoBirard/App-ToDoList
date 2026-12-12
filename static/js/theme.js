/**
 * Gestionnaire du moteur visuel : Thèmes Sombre/Clair et Arrière-plans dynamiques (fondu/couleur).
 */

import { state, DEFAULT_PRO_BG, DEFAULT_LIGHT_BG, PRESETS, THEME_PROFILES } from './state.js';
import { api } from './api.js';
import { renderIcon } from './icons.js';

let currentActiveBg = null;
let currentActiveLayer = 1;

function notifyNativeTitlebar(bgOverride = null) {
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.set_titlebar_style) {
    try {
      const style = (state.settings && state.settings.titlebar_style) || 'transparent';
      window.webkit.messageHandlers.set_titlebar_style.postMessage(JSON.stringify({
        style,
        bg_color: bgOverride
      }));
    } catch (e) {
      console.warn('Erreur notification titlebar GTK4:', e);
    }
  }
}

export function applyThemeStyle(styleId, accentColor = null, persist = true) {
  const cleanStyle = styleId || 'pro';
  if (persist) {
    localStorage.setItem('todolist_theme_style', cleanStyle);
  }

  // En mode clair, on préserve la lisibilité de la palette claire sans surcouche sombre artistique
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  if (isLight) {
    document.documentElement.removeAttribute('data-theme-style');
    document.documentElement.style.removeProperty('--accent');
    return;
  }

  if (cleanStyle === 'pro') {
    document.documentElement.removeAttribute('data-theme-style');
  } else {
    document.documentElement.setAttribute('data-theme-style', cleanStyle);
  }
  if (accentColor) {
    document.documentElement.style.setProperty('--accent', accentColor);
  } else {
    document.documentElement.style.removeProperty('--accent');
  }
}

export function applyActiveBackground(immediate = false) {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  let targetBg = null;

  // 1. Si on est dans un dossier avec un fond personnalisé dédié
  const currentViewNum = Number(state.currentView);
  if (!isNaN(currentViewNum) && currentViewNum > 0) {
    const folder = state.folders.find(f => Number(f.id) === currentViewNum);
    if (folder && folder.bg_type && folder.bg_type !== 'default') {
      if (folder.bg_type === 'solid' && folder.bg_color1) {
        targetBg = folder.bg_color1;
        applyThemeStyle('pro', null, false);
      } else if (folder.bg_type === 'gradient') {
        const c1 = folder.bg_color1 || '#161a24';
        const c2 = folder.bg_color2 || '#2d3345';
        const angle = folder.bg_angle || 135;
        targetBg = `linear-gradient(${angle}deg, ${c1} 0%, ${c2} 100%)`;
        applyThemeStyle('pro', null, false);
      } else if (folder.bg_type === 'preset' && folder.bg_color1) {
        const presetKey = folder.bg_color1;
        targetBg = PRESETS[presetKey] || DEFAULT_PRO_BG;
        const profile = THEME_PROFILES[presetKey];
        if (profile) {
          applyThemeStyle(profile.styleId, profile.accent, false);
        }
      } else if ((folder.bg_type === 'image' || folder.bg_type === 'custom') && folder.bg_color1) {
        targetBg = folder.bg_color1.startsWith('url(') ? folder.bg_color1 : `url('${folder.bg_color1}') center / cover no-repeat fixed #08090c`;
        applyThemeStyle('pro', null, false);
      }
    } else if (folder && folder.bg_type === 'default') {
      // Restaurer le style du thème principal actif
      const savedStyle = localStorage.getItem('todolist_theme_style') || 'pro';
      const matchingEntry = Object.values(THEME_PROFILES).find(p => p.styleId === savedStyle);
      applyThemeStyle(savedStyle, matchingEntry ? matchingEntry.accent : null, false);
    }
  } else {
    // Vues générales ('all', 'pending', 'completed')
    const savedStyle = localStorage.getItem('todolist_theme_style') || 'pro';
    const matchingEntry = Object.values(THEME_PROFILES).find(p => p.styleId === savedStyle);
    applyThemeStyle(savedStyle, matchingEntry ? matchingEntry.accent : null, false);
  }

  // 2. Si on est en mode clair
  if (!targetBg && isLight) {
    targetBg = DEFAULT_LIGHT_BG;
  }

  // 3. Sinon, restaurer le fond principal sombre
  if (!targetBg) {
    targetBg = state.mainBg || DEFAULT_PRO_BG;
  }

  if (targetBg === currentActiveBg) return;
  currentActiveBg = targetBg;

  const applyBgToElement = (el, bg) => {
    if (!el) return;
    if (bg && bg.includes('url(')) {
      const match = bg.match(/url\((['"]?)(.*?)\1\)/);
      const imgUrl = match ? match[2] : bg;
      el.style.backgroundImage = `url("${imgUrl}")`;
      el.style.backgroundPosition = 'center center';
      el.style.backgroundSize = 'cover';
      el.style.backgroundRepeat = 'no-repeat';
      el.style.backgroundAttachment = 'fixed';
      el.style.backgroundColor = '#08090c';
    } else {
      el.style.backgroundImage = 'none';
      el.style.backgroundPosition = '';
      el.style.backgroundSize = '';
      el.style.backgroundRepeat = '';
      el.style.backgroundAttachment = '';
      el.style.backgroundColor = '';
      el.style.background = bg;
    }
  };

  // Définir la variable CSS sur la racine et sur le body
  document.documentElement.style.setProperty('--active-bg', targetBg);
  applyBgToElement(document.body, targetBg);

  const layer1 = document.getElementById('bg-layer-1');
  const layer2 = document.getElementById('bg-layer-2');

  // Si les couches n'existent pas encore (fallback)
  if (!layer1 || !layer2) {
    return;
  }

  if (immediate) {
    applyBgToElement(layer1, targetBg);
    layer1.className = 'app-bg-layer active-layer';
    layer2.className = 'app-bg-layer hidden-layer';
    currentActiveLayer = 1;
    return;
  }

  // Fondu croisé ultra-fluide entre les 2 couches d'arrière-plan (zéro flash blanc)
  const nextLayer = currentActiveLayer === 1 ? layer2 : layer1;
  const prevLayer = currentActiveLayer === 1 ? layer1 : layer2;

  applyBgToElement(nextLayer, targetBg);
  nextLayer.className = 'app-bg-layer active-layer';
  prevLayer.className = 'app-bg-layer hidden-layer';

  currentActiveLayer = currentActiveLayer === 1 ? 2 : 1;
}

export function initTheme() {
  const saved = localStorage.getItem('todolist_theme') || 'dark';
  applyTheme(saved);
}

export function applyTheme(theme) {
  const themeIcon = document.getElementById('theme-icon');
  const themeLabel = document.getElementById('theme-label');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');

  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.removeAttribute('data-theme-style');
    document.documentElement.style.removeProperty('--accent');
    if (themeIcon) themeIcon.innerHTML = renderIcon('sun');
    if (themeLabel) themeLabel.textContent = 'Mode Clair';
    if (themeColorMeta) themeColorMeta.setAttribute('content', '#f4f7fc');
    notifyNativeTitlebar('#f4f7fc');
  } else {
    document.documentElement.removeAttribute('data-theme');
    const savedStyle = localStorage.getItem('todolist_theme_style') || 'pro';
    const matchingEntry = Object.values(THEME_PROFILES).find(p => p.styleId === savedStyle);
    applyThemeStyle(savedStyle, matchingEntry ? matchingEntry.accent : null, false);
    if (themeIcon) themeIcon.innerHTML = renderIcon('moon');
    if (themeLabel) themeLabel.textContent = 'Mode Sombre';
    if (themeColorMeta) themeColorMeta.setAttribute('content', '#08090c');
    notifyNativeTitlebar(state.mainBg || DEFAULT_PRO_BG);
  }
  localStorage.setItem('todolist_theme', theme);
  applyActiveBackground();
}

export function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'light' ? 'dark' : 'light');
}

export async function setMainBackground(bgValue) {
  state.mainBg = bgValue;
  try {
    localStorage.setItem('todolist_main_bg', bgValue);
  } catch (e) {
    console.warn('localStorage setItem failed:', e);
  }
  if (document.documentElement.getAttribute('data-theme') === 'light') {
    applyTheme('dark');
  } else {
    applyActiveBackground();
  }
  try {
    await api('/api/settings', 'PUT', { main_background: bgValue });
  } catch (e) {
    console.warn('API update main_background failed:', e);
  }
}
