/**
 * Gestion de l'état applicatif centralisé et constantes de design.
 */

export const DEFAULT_PRO_BG = 'linear-gradient(135deg, #08090c 0%, #131620 50%, #1a1e2b 100%)';
export const DEFAULT_LIGHT_BG = 'linear-gradient(145deg, #f8faff 0%, #eef3fc 52%, #e4ecfa 100%)';

export const PRESETS = {
  // Thèmes Clairs & Lumineux
  'light-porcelain': 'linear-gradient(145deg, #f8faff 0%, #eef3fc 52%, #e4ecfa 100%)',
  'light-paper': 'linear-gradient(145deg, #fdfbf7 0%, #f6efe4 52%, #ede3d3 100%)',
  'light-sakura': 'linear-gradient(145deg, #fff8fa 0%, #fcebf2 52%, #f8dce8 100%)',
  'light-matcha': 'linear-gradient(145deg, #f5fbf7 0%, #e8f5ec 52%, #d8ede0 100%)',
  'light-nordic': 'linear-gradient(145deg, #f4f9fd 0%, #e6f2fa 52%, #d6e8f6 100%)',
  'light-lavender': 'linear-gradient(145deg, #faf7ff 0%, #f1eafd 52%, #e6dcfb 100%)',
  'light-peach': 'linear-gradient(145deg, #fffaf5 0%, #feefe3 52%, #fce2cf 100%)',
  'light-sand': 'linear-gradient(145deg, #fafafa 0%, #f2f2f0 52%, #e7e6e2 100%)',

  // Essentiels Sombres Pro & Nouvelles Ambiances Sombres
  'pro-dark': 'linear-gradient(135deg, #08090c 0%, #131620 50%, #1a1e2b 100%)',
  'carbon': 'linear-gradient(135deg, #050505 0%, #141414 50%, #1f1f1f 100%)',
  'midnight': 'linear-gradient(135deg, #070c18 0%, #0f1629 50%, #17213d 100%)',
  'slate': 'linear-gradient(135deg, #0f172a 0%, #172136 50%, #1e293b 100%)',
  'emerald': 'linear-gradient(135deg, #05140e 0%, #0a2017 50%, #102d21 100%)',
  'violet': 'linear-gradient(135deg, #11081c 0%, #190e29 50%, #25143a 100%)',
  'nord-dark': 'linear-gradient(135deg, #1b2230 0%, #242e40 50%, #2e3a50 100%)',
  'dracula': 'linear-gradient(135deg, #191a24 0%, #232536 50%, #2c2842 100%)',
  'ocean-abyss': 'linear-gradient(135deg, #04121d 0%, #082336 50%, #0c354f 100%)',
  'rose-noir': 'linear-gradient(135deg, #160911 0%, #260f1d 50%, #361428 100%)',
  'espresso': 'linear-gradient(135deg, #140f0c 0%, #221914 50%, #30231b 100%)',
  'aurora': 'linear-gradient(135deg, #06141b 0%, #0d2433 48%, #151b38 100%)',

  // Univers Artistiques Clairs (Illustrations vectorielles immersives)
  'light-kyoto': 'url("/assets/themes/light-kyoto-sakura.svg") center / cover no-repeat fixed #fff5f7',
  'light-atelier': 'url("/assets/themes/light-bauhaus-atelier.svg") center / cover no-repeat fixed #fbf9f4',
  'light-botanical': 'url("/assets/themes/light-botanical-greenhouse.svg") center / cover no-repeat fixed #f6fcf8',
  'light-alps': 'url("/assets/themes/light-alpine-clouds.svg") center / cover no-repeat fixed #f0f9ff',
  'light-mediterranean': 'url("/assets/themes/light-mediterranean-arch.svg") center / cover no-repeat fixed #fffaf3',

  // Univers Artistiques & Subcultures Sombres (Textures et décors complets)
  'dark-cosmos': 'url("/assets/themes/dark-cosmos-nebula.svg") center / cover no-repeat fixed #04050e',
  'dark-samurai': 'url("/assets/themes/dark-crimson-moon.svg") center / cover no-repeat fixed #070408',
  'dark-biolum': 'url("/assets/themes/dark-bioluminescent-forest.svg") center / cover no-repeat fixed #030d12',
  'dark-artdeco': 'url("/assets/themes/dark-artdeco-gatsby.svg") center / cover no-repeat fixed #070a14',
  'dark-blueprint': 'url("/assets/themes/dark-tech-blueprint.svg") center / cover no-repeat fixed #071426',
  'street': 'url("/assets/themes/street-brick-graffiti.svg") center / cover no-repeat fixed #0b0c10',
  'techno': 'url("/assets/themes/techno-concrete-laser.svg") center / cover no-repeat fixed #030304',
  'cyberpunk': 'url("/assets/themes/cyberpunk-netrunner-hack.svg") center / cover no-repeat fixed #05010a',
  'y2k': 'url("/assets/themes/y2k-liquid-chrome.svg") center / cover no-repeat fixed #131525',
  'arcade': 'url("/assets/themes/arcade-synthwave-grid.svg") center / cover no-repeat fixed #180524',
  'luxury': 'url("/assets/themes/luxury-black-gold-marble.svg") center / cover no-repeat fixed #0b0a0c',
  'zen': 'url("/assets/themes/zen-mist-bamboo.svg") center / cover no-repeat fixed #05130f',
  'lava': 'url("/assets/themes/lava-lamp-magma.svg") center / cover no-repeat fixed #18020a'
};

export const THEME_PROFILES = {
  // Profils Clairs
  'light-porcelain': { mode: 'light', styleId: 'light-porcelain', accent: '#4f46e5', accentHover: '#4338ca', titlebar: 'transparent', metaColor: '#f4f7fc' },
  'light-paper': { mode: 'light', styleId: 'light-paper', accent: '#b45309', accentHover: '#92400e', titlebar: 'transparent', metaColor: '#faf5ec' },
  'light-sakura': { mode: 'light', styleId: 'light-sakura', accent: '#db2777', accentHover: '#be185d', titlebar: 'transparent', metaColor: '#fdf2f6' },
  'light-matcha': { mode: 'light', styleId: 'light-matcha', accent: '#059669', accentHover: '#047857', titlebar: 'transparent', metaColor: '#eef8f1' },
  'light-nordic': { mode: 'light', styleId: 'light-nordic', accent: '#0284c7', accentHover: '#0369a1', titlebar: 'transparent', metaColor: '#edf5fb' },
  'light-lavender': { mode: 'light', styleId: 'light-lavender', accent: '#7c3aed', accentHover: '#6d28d9', titlebar: 'transparent', metaColor: '#f4effe' },
  'light-peach': { mode: 'light', styleId: 'light-peach', accent: '#ea580c', accentHover: '#c2410c', titlebar: 'transparent', metaColor: '#fef3e9' },
  'light-sand': { mode: 'light', styleId: 'light-sand', accent: '#27272a', accentHover: '#18181b', titlebar: 'transparent', metaColor: '#f5f5f4' },

  // Profils Sombres Pro & Ambiances
  'pro-dark': { mode: 'dark', styleId: 'pro', accent: '#6366f1', accentHover: '#4f46e5', titlebar: 'transparent', metaColor: '#08090c' },
  'carbon': { mode: 'dark', styleId: 'carbon', accent: '#9ca3af', accentHover: '#6b7280', titlebar: 'match-bg', metaColor: '#050505' },
  'midnight': { mode: 'dark', styleId: 'midnight', accent: '#3b82f6', accentHover: '#2563eb', titlebar: 'transparent', metaColor: '#070c18' },
  'slate': { mode: 'dark', styleId: 'slate', accent: '#38bdf8', accentHover: '#0284c7', titlebar: 'glass', metaColor: '#0f172a' },
  'emerald': { mode: 'dark', styleId: 'emerald', accent: '#10b981', accentHover: '#059669', titlebar: 'transparent', metaColor: '#05140e' },
  'violet': { mode: 'dark', styleId: 'violet', accent: '#a855f7', accentHover: '#9333ea', titlebar: 'transparent', metaColor: '#11081c' },
  'nord-dark': { mode: 'dark', styleId: 'nord-dark', accent: '#88c0d0', accentHover: '#5e81ac', titlebar: 'match-bg', metaColor: '#1b2230' },
  'dracula': { mode: 'dark', styleId: 'dracula', accent: '#bd93f9', accentHover: '#9f6ef5', titlebar: 'match-bg', metaColor: '#191a24' },
  'ocean-abyss': { mode: 'dark', styleId: 'ocean-abyss', accent: '#06b6d4', accentHover: '#0891b2', titlebar: 'match-bg', metaColor: '#04121d' },
  'rose-noir': { mode: 'dark', styleId: 'rose-noir', accent: '#f43f5e', accentHover: '#e11d48', titlebar: 'match-bg', metaColor: '#160911' },
  'espresso': { mode: 'dark', styleId: 'espresso', accent: '#f59e0b', accentHover: '#d97706', titlebar: 'match-bg', metaColor: '#140f0c' },
  'aurora': { mode: 'dark', styleId: 'aurora', accent: '#2dd4bf', accentHover: '#14b8a6', titlebar: 'glass', metaColor: '#06141b' },

  // Profils Artistiques Clairs
  'light-kyoto': { mode: 'light', styleId: 'light-kyoto', accent: '#e11d48', accentHover: '#be123c', titlebar: 'transparent', metaColor: '#fff5f7' },
  'light-atelier': { mode: 'light', styleId: 'light-atelier', accent: '#2563eb', accentHover: '#1d4ed8', titlebar: 'transparent', metaColor: '#fbf9f4' },
  'light-botanical': { mode: 'light', styleId: 'light-botanical', accent: '#059669', accentHover: '#047857', titlebar: 'transparent', metaColor: '#f6fcf8' },
  'light-alps': { mode: 'light', styleId: 'light-alps', accent: '#0284c7', accentHover: '#0369a1', titlebar: 'transparent', metaColor: '#f0f9ff' },
  'light-mediterranean': { mode: 'light', styleId: 'light-mediterranean', accent: '#c2410c', accentHover: '#9a3412', titlebar: 'transparent', metaColor: '#fffaf3' },

  // Profils Artistiques Sombres
  'dark-cosmos': { mode: 'dark', styleId: 'dark-cosmos', accent: '#38bdf8', accentHover: '#0284c7', titlebar: 'glass', metaColor: '#04050e' },
  'dark-samurai': { mode: 'dark', styleId: 'dark-samurai', accent: '#ef4444', accentHover: '#dc2626', titlebar: 'match-bg', metaColor: '#070408' },
  'dark-biolum': { mode: 'dark', styleId: 'dark-biolum', accent: '#2dd4bf', accentHover: '#0d9488', titlebar: 'zen', metaColor: '#030d12' },
  'dark-artdeco': { mode: 'dark', styleId: 'dark-artdeco', accent: '#eab308', accentHover: '#ca8a04', titlebar: 'luxury', metaColor: '#070a14' },
  'dark-blueprint': { mode: 'dark', styleId: 'dark-blueprint', accent: '#60a5fa', accentHover: '#3b82f6', titlebar: 'glass', metaColor: '#071426' },
  'street': { mode: 'dark', styleId: 'street', accent: '#ccff00', titlebar: 'street', metaColor: '#0b0c10' },
  'techno': { mode: 'dark', styleId: 'techno', accent: '#ffffff', titlebar: 'techno', metaColor: '#030304' },
  'cyberpunk': { mode: 'dark', styleId: 'cyberpunk', accent: '#ff007f', titlebar: 'cyberpunk', metaColor: '#05010a' },
  'y2k': { mode: 'dark', styleId: 'y2k', accent: '#e879f9', titlebar: 'y2k', metaColor: '#131525' },
  'arcade': { mode: 'dark', styleId: 'arcade', accent: '#f43f5e', titlebar: 'arcade', metaColor: '#180524' },
  'luxury': { mode: 'dark', styleId: 'luxury', accent: '#f59e0b', titlebar: 'luxury', metaColor: '#0b0a0c' },
  'zen': { mode: 'dark', styleId: 'zen', accent: '#34d399', titlebar: 'zen', metaColor: '#05130f' },
  'lava': { mode: 'dark', styleId: 'lava', accent: '#ff5500', titlebar: 'lava', metaColor: '#18020a' }
};

function loadSavedSet(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map(Number).filter(n => !isNaN(n)) : []);
  } catch {
    return new Set();
  }
}

export const state = {
  folders: [],
  tasks: [],
  settings: {},
  mainBg: DEFAULT_PRO_BG,
  lightBg: localStorage.getItem('todolist_light_bg') || DEFAULT_LIGHT_BG,
  currentView: 'all',    // 'all', 'pending', 'completed', 'orgchart', ou folderId (int)
  currentFilter: 'all',  // 'all', 'pending', 'completed'
  searchQuery: '',
  sortBy: localStorage.getItem('todolist_sort_by') || 'default',
  includeSubfolderTasks: localStorage.getItem('todolist_include_subfolders') !== '0',
  collapsedFolders: loadSavedSet('todolist_collapsed_folders'),
  orgchartCollapsed: loadSavedSet('todolist_orgchart_collapsed'),
  orgchartOrientation: localStorage.getItem('todolist_orgchart_orientation') || 'vertical',
};

export function saveCollapsedFolders() {
  try {
    localStorage.setItem('todolist_collapsed_folders', JSON.stringify([...state.collapsedFolders]));
  } catch {
    // ignore storage errors
  }
}

export function saveOrgchartCollapsed() {
  try {
    localStorage.setItem('todolist_orgchart_collapsed', JSON.stringify([...state.orgchartCollapsed]));
  } catch {
    // ignore storage errors
  }
}

export function getChildFolders(parentId = null) {
  const normParent = parentId === null || parentId === undefined ? null : Number(parentId);
  return state.folders.filter(f => {
    const fParent = f.parent_id === null || f.parent_id === undefined ? null : Number(f.parent_id);
    return fParent === normParent;
  });
}

export function getDescendantFolderIds(folderId) {
  const result = new Set();
  const stack = getChildFolders(folderId).map(f => Number(f.id));
  while (stack.length > 0) {
    const curr = stack.pop();
    if (!result.has(curr)) {
      result.add(curr);
      getChildFolders(curr).forEach(child => stack.push(Number(child.id)));
    }
  }
  return result;
}

export function getFolderPath(folderId) {
  const path = [];
  const visited = new Set();
  let curr = state.folders.find(f => f.id === Number(folderId));
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    path.unshift(curr);
    curr = curr.parent_id ? state.folders.find(f => f.id === Number(curr.parent_id)) : null;
  }
  return path;
}

export function getFlattenedFolderTree(excludeIds = new Set()) {
  const result = [];
  const visited = new Set();

  function walk(parentId, depth) {
    const children = getChildFolders(parentId);
    for (const folder of children) {
      if (visited.has(folder.id) || excludeIds.has(folder.id)) continue;
      visited.add(folder.id);
      const subChildren = getChildFolders(folder.id).filter(c => !excludeIds.has(c.id));
      result.push({ folder, depth, hasChildren: subChildren.length > 0 });
      walk(folder.id, depth + 1);
    }
  }

  walk(null, 0);

  for (const folder of state.folders) {
    if (!visited.has(folder.id) && !excludeIds.has(folder.id)) {
      visited.add(folder.id);
      const subChildren = getChildFolders(folder.id).filter(c => !excludeIds.has(c.id));
      result.push({ folder, depth: 0, hasChildren: subChildren.length > 0 });
      walk(folder.id, 1);
    }
  }

  return result;
}

export function getFolderBranchStats(folderId) {
  const descendants = getDescendantFolderIds(folderId);
  const directTasks = state.tasks.filter(t => t.folder_id === folderId);
  const allIds = new Set([folderId, ...descendants]);
  const branchTasks = state.tasks.filter(t => allIds.has(t.folder_id));

  const directTotal = directTasks.length;
  const directPending = directTasks.filter(t => !t.completed).length;
  const directCompleted = directTotal - directPending;

  const branchTotal = branchTasks.length;
  const branchPending = branchTasks.filter(t => !t.completed).length;
  const branchCompleted = branchTotal - branchPending;
  const branchPercent = branchTotal > 0 ? Math.round((branchCompleted / branchTotal) * 100) : 0;

  return {
    directTotal,
    directPending,
    directCompleted,
    branchTotal,
    branchPending,
    branchCompleted,
    branchPercent,
    subfolderCount: descendants.size
  };
}

export function getCurrentViewTasks() {
  if (state.currentView === 'pending') {
    return state.tasks.filter(t => !t.completed);
  } else if (state.currentView === 'completed') {
    return state.tasks.filter(t => t.completed);
  } else if (typeof state.currentView === 'number') {
    const viewId = Number(state.currentView);
    if (state.includeSubfolderTasks) {
      const ids = new Set([viewId, ...getDescendantFolderIds(viewId)]);
      return state.tasks.filter(t => ids.has(Number(t.folder_id)));
    }
    return state.tasks.filter(t => Number(t.folder_id) === viewId);
  }
  return state.tasks;
}

export function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function safeHexColor(color, fallback = '#6366f1') {
  return color && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)
    ? color
    : fallback;
}
