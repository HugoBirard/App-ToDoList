/**
 * Gestion de l'état applicatif centralisé et constantes de design.
 */

export const DEFAULT_PRO_BG = 'linear-gradient(135deg, #08090c 0%, #131620 50%, #1a1e2b 100%)';
export const DEFAULT_LIGHT_BG = 'radial-gradient(circle at 12% 10%, rgba(99, 102, 241, 0.11) 0%, transparent 45%), radial-gradient(circle at 88% 85%, rgba(14, 165, 233, 0.09) 0%, transparent 48%), linear-gradient(145deg, #f8faff 0%, #f1f5fb 52%, #e8eff8 100%)';

export const PRESETS = {
  // Essentiels Pro & Épurés (Classiques conservés)
  'pro-dark': 'linear-gradient(135deg, #08090c 0%, #131620 50%, #1a1e2b 100%)',
  'carbon': 'linear-gradient(135deg, #050505 0%, #141414 50%, #1f1f1f 100%)',
  'midnight': 'linear-gradient(135deg, #070c18 0%, #0f1629 50%, #17213d 100%)',
  'slate': 'linear-gradient(135deg, #0f172a 0%, #172136 50%, #1e293b 100%)',
  'emerald': 'linear-gradient(135deg, #05140e 0%, #0a2017 50%, #102d21 100%)',
  'violet': 'linear-gradient(135deg, #11081c 0%, #190e29 50%, #25143a 100%)',

  // Nouveaux Univers Artistiques & Subcultures Immersifs (Textures et décors complets)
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
  'pro-dark': { styleId: 'pro', accent: '#6366f1', titlebar: 'transparent' },
  'carbon': { styleId: 'carbon', accent: '#9ca3af', titlebar: 'match-bg' },
  'midnight': { styleId: 'midnight', accent: '#3b82f6', titlebar: 'transparent' },
  'slate': { styleId: 'slate', accent: '#38bdf8', titlebar: 'glass' },
  'emerald': { styleId: 'emerald', accent: '#10b981', titlebar: 'transparent' },
  'violet': { styleId: 'violet', accent: '#a855f7', titlebar: 'transparent' },
  'street': { styleId: 'street', accent: '#ccff00', titlebar: 'street' },
  'techno': { styleId: 'techno', accent: '#ffffff', titlebar: 'techno' },
  'cyberpunk': { styleId: 'cyberpunk', accent: '#ff007f', titlebar: 'cyberpunk' },
  'y2k': { styleId: 'y2k', accent: '#e879f9', titlebar: 'y2k' },
  'arcade': { styleId: 'arcade', accent: '#f43f5e', titlebar: 'arcade' },
  'luxury': { styleId: 'luxury', accent: '#f59e0b', titlebar: 'luxury' },
  'zen': { styleId: 'zen', accent: '#34d399', titlebar: 'zen' },
  'lava': { styleId: 'lava', accent: '#ff5500', titlebar: 'lava' }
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
