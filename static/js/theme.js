/**
 * Gestionnaire du moteur visuel : Thèmes Sombre/Clair, profils de couleurs et arrière-plans dynamiques.
 */

import { state, DEFAULT_PRO_BG, DEFAULT_LIGHT_BG, PRESETS, THEME_PROFILES } from './state.js';
import { api } from './api.js';
import { renderIcon } from './icons.js';

let currentActiveBg = null;
let currentActiveLayer = 1;

function findProfileByStyleId(styleId) {
  return Object.values(THEME_PROFILES).find(p => p.styleId === styleId) || null;
}

function hexToRgba(hex, alpha) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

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
  const isLightStyle = cleanStyle.startsWith('light-');
  const isLightMode = document.documentElement.getAttribute('data-theme') === 'light';

  if (persist) {
    if (isLightStyle) {
      localStorage.setItem('todolist_light_style', cleanStyle);
    } else {
      localStorage.setItem('todolist_theme_style', cleanStyle);
    }
  }

  // En mode clair, on n'applique que les styles clairs ; en mode sombre, uniquement les styles sombres
  if (isLightMode && !isLightStyle) {
    const savedLightStyle = localStorage.getItem('todolist_light_style') || 'light-porcelain';
    const lightProfile = findProfileByStyleId(savedLightStyle);
    applyThemeStyle(savedLightStyle, lightProfile ? lightProfile.accent : null, false);
    return;
  }

  if (!isLightMode && isLightStyle) {
    const savedDarkStyle = localStorage.getItem('todolist_theme_style') || 'pro';
    const darkProfile = findProfileByStyleId(savedDarkStyle);
    applyThemeStyle(savedDarkStyle, darkProfile ? darkProfile.accent : null, false);
    return;
  }

  const profile = findProfileByStyleId(cleanStyle);
  const resolvedAccent = accentColor || (profile ? profile.accent : null);

  if (cleanStyle === 'pro' || cleanStyle === 'light-porcelain') {
    document.documentElement.removeAttribute('data-theme-style');
  } else {
    document.documentElement.setAttribute('data-theme-style', cleanStyle);
  }

  if (resolvedAccent) {
    document.documentElement.style.setProperty('--accent', resolvedAccent);
    if (profile && profile.accentHover) {
      document.documentElement.style.setProperty('--accent-hover', profile.accentHover);
    } else {
      document.documentElement.style.removeProperty('--accent-hover');
    }
    const softTint = hexToRgba(resolvedAccent, isLightMode ? 0.11 : 0.18);
    if (softTint) {
      document.documentElement.style.setProperty('--accent-light', softTint);
    } else {
      document.documentElement.style.removeProperty('--accent-light');
    }
  } else {
    document.documentElement.style.removeProperty('--accent');
    document.documentElement.style.removeProperty('--accent-hover');
    document.documentElement.style.removeProperty('--accent-light');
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
        applyThemeStyle(isLight ? 'light-porcelain' : 'pro', null, false);
      } else if (folder.bg_type === 'gradient') {
        const c1 = folder.bg_color1 || '#161a24';
        const c2 = folder.bg_color2 || '#2d3345';
        const angle = folder.bg_angle || 135;
        targetBg = `linear-gradient(${angle}deg, ${c1} 0%, ${c2} 100%)`;
        applyThemeStyle(isLight ? 'light-porcelain' : 'pro', null, false);
      } else if (folder.bg_type === 'preset' && folder.bg_color1) {
        const presetKey = folder.bg_color1;
        targetBg = PRESETS[presetKey] || (isLight ? DEFAULT_LIGHT_BG : DEFAULT_PRO_BG);
        const profile = THEME_PROFILES[presetKey];
        if (profile && ((isLight && profile.mode === 'light') || (!isLight && profile.mode !== 'light'))) {
          applyThemeStyle(profile.styleId, profile.accent, false);
        }
      } else if ((folder.bg_type === 'image' || folder.bg_type === 'custom') && folder.bg_color1) {
        targetBg = folder.bg_color1.startsWith('url(') ? folder.bg_color1 : `url('${folder.bg_color1}') center / cover no-repeat fixed #08090c`;
        applyThemeStyle(isLight ? 'light-porcelain' : 'pro', null, false);
      }
    } else if (folder && folder.bg_type === 'default') {
      restoreActiveModeStyle(isLight);
    }
  } else {
    restoreActiveModeStyle(isLight);
  }

  // 2. Si on est en mode clair
  if (!targetBg && isLight) {
    targetBg = state.lightBg || DEFAULT_LIGHT_BG;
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
      el.style.backgroundColor = isLight ? '#f4f7fc' : '#08090c';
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

  const nextLayer = currentActiveLayer === 1 ? layer2 : layer1;
  const prevLayer = currentActiveLayer === 1 ? layer1 : layer2;

  applyBgToElement(nextLayer, targetBg);
  nextLayer.className = 'app-bg-layer active-layer';
  prevLayer.className = 'app-bg-layer hidden-layer';

  currentActiveLayer = currentActiveLayer === 1 ? 2 : 1;
}

function restoreActiveModeStyle(isLight) {
  if (isLight) {
    const savedLightStyle = localStorage.getItem('todolist_light_style') || 'light-porcelain';
    const profile = findProfileByStyleId(savedLightStyle);
    applyThemeStyle(savedLightStyle, profile ? profile.accent : null, false);
  } else {
    const savedDarkStyle = localStorage.getItem('todolist_theme_style') || 'pro';
    const profile = findProfileByStyleId(savedDarkStyle);
    applyThemeStyle(savedDarkStyle, profile ? profile.accent : null, false);
  }
}

export function initTheme() {
  const savedLightBg = localStorage.getItem('todolist_light_bg');
  if (savedLightBg) state.lightBg = savedLightBg;

  const saved = localStorage.getItem('todolist_theme') || 'dark';
  applyTheme(saved);
}

export function applyTheme(theme) {
  const themeIcon = document.getElementById('theme-icon');
  const themeLabel = document.getElementById('theme-label');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');

  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
    const savedLightStyle = localStorage.getItem('todolist_light_style') || 'light-porcelain';
    const lightProfile = findProfileByStyleId(savedLightStyle);
    const metaColor = (lightProfile && lightProfile.metaColor) || '#f4f7fc';
    applyThemeStyle(savedLightStyle, lightProfile ? lightProfile.accent : null, false);
    if (themeIcon) themeIcon.innerHTML = renderIcon('sun');
    if (themeLabel) themeLabel.textContent = 'Mode Clair';
    if (themeColorMeta) themeColorMeta.setAttribute('content', metaColor);
    notifyNativeTitlebar(metaColor);
  } else {
    document.documentElement.removeAttribute('data-theme');
    const savedDarkStyle = localStorage.getItem('todolist_theme_style') || 'pro';
    const darkProfile = findProfileByStyleId(savedDarkStyle);
    const metaColor = (darkProfile && darkProfile.metaColor) || '#08090c';
    applyThemeStyle(savedDarkStyle, darkProfile ? darkProfile.accent : null, false);
    if (themeIcon) themeIcon.innerHTML = renderIcon('moon');
    if (themeLabel) themeLabel.textContent = 'Mode Sombre';
    if (themeColorMeta) themeColorMeta.setAttribute('content', metaColor);
    notifyNativeTitlebar(state.mainBg || metaColor);
  }
  localStorage.setItem('todolist_theme', theme);
  applyActiveBackground();
}

export function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'light' ? 'dark' : 'light');
}

export async function setMainBackground(bgValue, options = {}) {
  const targetMode = options.mode === 'light' ? 'light' : 'dark';

  if (targetMode === 'light') {
    state.lightBg = bgValue || DEFAULT_LIGHT_BG;
    try {
      localStorage.setItem('todolist_light_bg', state.lightBg);
    } catch (e) {
      console.warn('localStorage setItem light_bg failed:', e);
    }
    applyTheme('light');
    return;
  }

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
    notifyNativeTitlebar(bgValue);
  }
  try {
    await api('/api/settings', 'PUT', { main_background: bgValue });
  } catch (e) {
    console.warn('API update main_background failed:', e);
  }
}
