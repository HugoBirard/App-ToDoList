/**
 * Composant de gestion et rendu de l'arborescence des dossiers, sous-dossiers,
 * fil d'Ariane et vues rapides (y compris l'Organigramme).
 */

import {
  state,
  getCurrentViewTasks,
  escapeHtml,
  safeHexColor,
  getChildFolders,
  getDescendantFolderIds,
  getFolderPath,
  getFolderBranchStats,
  saveCollapsedFolders
} from '../state.js';
import { applyActiveBackground } from '../theme.js';
import { renderTasks } from './tasks.js';
import { api } from '../api.js';
import { openAddFolderModal, openEditFolderModal, showConfirmDialog, showToast } from './modals.js';
import { renderIcon } from '../icons.js';
import { updateFolderDropdown, syncFolderDropdownToView } from './dropdowns.js';
import { renderOrgChart } from './orgchart.js';

let draggedFolderId = null;

function setTaskViewVisibility(isOrgChart) {
  const orgSection = document.getElementById('orgchart-view');
  const progressBox = document.querySelector('.progress-container');
  const addCard = document.querySelector('.add-task-card');
  const filterBar = document.querySelector('.filter-actions-bar');
  const taskWrapper = document.querySelector('.task-list-wrapper');
  const subStrip = document.getElementById('subfolder-strip');
  const searchBox = document.querySelector('.search-box');

  if (orgSection) orgSection.classList.toggle('hidden', !isOrgChart);
  if (progressBox) progressBox.classList.toggle('hidden', isOrgChart);
  if (addCard) addCard.classList.toggle('hidden', isOrgChart);
  if (filterBar) filterBar.classList.toggle('hidden', isOrgChart);
  if (taskWrapper) taskWrapper.classList.toggle('hidden', isOrgChart);
  if (searchBox) searchBox.classList.toggle('hidden', isOrgChart);
  if (subStrip && isOrgChart) subStrip.classList.add('hidden');
}

export function renderFolders() {
  renderFolderSelect();
  renderFolderList();
  renderCounters();
  updateProgress();
  updateHeaderWeeklyState();
  renderFolderBreadcrumb();
  renderSubfolderStrip();
  if (state.currentView === 'orgchart') {
    renderOrgChart();
  }
}

export function renderFolderSelect() {
  updateFolderDropdown();
}

function buildFolderTreeContext() {
  const folderIds = new Set();
  const childrenByParent = new Map();
  for (const f of state.folders) {
    const fid = Number(f.id);
    folderIds.add(fid);
    const pid = (f.parent_id === null || f.parent_id === undefined) ? null : Number(f.parent_id);
    let list = childrenByParent.get(pid);
    if (!list) {
      list = [];
      childrenByParent.set(pid, list);
    }
    list.push(f);
  }

  // O(T) comptage direct des tâches par dossier
  const directTotalByFolder = new Map();
  const directPendingByFolder = new Map();
  for (const t of state.tasks) {
    const fid = Number(t.folder_id);
    directTotalByFolder.set(fid, (directTotalByFolder.get(fid) || 0) + 1);
    if (!t.completed) {
      directPendingByFolder.set(fid, (directPendingByFolder.get(fid) || 0) + 1);
    }
  }

  // O(F) agrégation mémoïsée des statistiques par branche
  const statsByFolder = new Map();
  const visiting = new Set();
  function computeStats(folderId) {
    const fid = Number(folderId);
    const cached = statsByFolder.get(fid);
    if (cached) return cached;
    if (visiting.has(fid)) {
      return {
        directTotal: 0,
        directPending: 0,
        directCompleted: 0,
        branchTotal: 0,
        branchPending: 0,
        branchCompleted: 0,
        branchPercent: 0,
        subfolderCount: 0
      };
    }
    visiting.add(fid);

    const directTotal = directTotalByFolder.get(fid) || 0;
    const directPending = directPendingByFolder.get(fid) || 0;
    const directCompleted = directTotal - directPending;

    let branchTotal = directTotal;
    let branchPending = directPending;
    let subfolderCount = 0;

    const children = childrenByParent.get(fid) || [];
    for (const child of children) {
      const cStats = computeStats(child.id);
      branchTotal += cStats.branchTotal;
      branchPending += cStats.branchPending;
      subfolderCount += 1 + cStats.subfolderCount;
    }

    const branchCompleted = branchTotal - branchPending;
    const branchPercent = branchTotal > 0 ? Math.round((branchCompleted / branchTotal) * 100) : 0;
    const result = {
      directTotal,
      directPending,
      directCompleted,
      branchTotal,
      branchPending,
      branchCompleted,
      branchPercent,
      subfolderCount
    };
    statsByFolder.set(fid, result);
    visiting.delete(fid);
    return result;
  }

  for (const f of state.folders) {
    computeStats(f.id);
  }

  return { folderIds, childrenByParent, statsByFolder };
}

function renderFolderNodeInSidebar(folder, depth, targetEl, listEl, treeCtx) {
  const fid = Number(folder.id);
  const children = treeCtx.childrenByParent.get(fid) || [];
  const hasChildren = children.length > 0;
  const isCollapsed = state.collapsedFolders.has(folder.id);
  const stats = treeCtx.statsByFolder.get(fid) || { directPending: 0, branchPending: 0 };
  const safeColor = safeHexColor(folder.color, '#6366f1');

  const item = document.createElement('div');
  item.className = `folder-item ${state.currentView === folder.id ? 'active' : ''} ${depth > 0 ? 'is-subfolder' : ''}`;
  item.setAttribute('draggable', 'true');
  item.dataset.folderId = String(folder.id);
  item.dataset.depth = String(depth);
  if (depth > 0) {
    item.style.paddingLeft = `${10 + depth * 14}px`;
  }

  item.onclick = (e) => {
    if (e.target.closest('.folder-actions') || e.target.closest('.folder-chevron-btn') || item.classList.contains('dragging')) return;
    selectFolderView(folder.id);
  };

  const chevronHtml = hasChildren
    ? `<button type="button" class="folder-chevron-btn" title="${isCollapsed ? 'Déplier' : 'Replier'}" draggable="false">
         ${renderIcon(isCollapsed ? 'chevron-right' : 'chevron-down')}
       </button>`
    : `<span class="folder-chevron-spacer"></span>`;

  const weeklyBadge = folder.auto_reset_weekly
    ? `<span class="folder-mini-badge" title="Se réinitialise chaque semaine">${renderIcon('repeat')}</span>`
    : '';

  const bgBadge = (folder.bg_type && folder.bg_type !== 'default')
    ? `<span class="folder-mini-badge" title="Fond personnalisé">${renderIcon('palette')}</span>`
    : '';

  const countDisplay = hasChildren ? stats.branchPending : stats.directPending;
  const countTitle = hasChildren
    ? `${stats.directPending} directe(s), ${stats.branchPending} au total avec les sous-dossiers`
    : `${stats.directPending} tâche(s) à faire`;

  item.innerHTML = `
    <div class="folder-info">
      ${chevronHtml}
      <span class="folder-pill"></span>
      <span class="folder-icon">${renderIcon(folder.icon)}</span>
      <span class="folder-name" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
      ${weeklyBadge}
      ${bgBadge}
    </div>
    <div class="folder-actions">
      <span class="nav-count" title="${countTitle}">${countDisplay}</span>
      <button class="icon-btn add-subfolder-btn" title="Créer un sous-dossier" draggable="false">${renderIcon('plus')}</button>
      <button class="icon-btn edit-folder-btn" title="Modifier le dossier" draggable="false">${renderIcon('edit')}</button>
      <button class="icon-btn delete-folder-btn" title="Supprimer le dossier" draggable="false">${renderIcon('trash')}</button>
    </div>
  `;

  const pill = item.querySelector('.folder-pill');
  if (pill) pill.style.backgroundColor = safeColor;

  const chevronBtn = item.querySelector('.folder-chevron-btn');
  if (chevronBtn) {
    chevronBtn.onclick = (e) => {
      e.stopPropagation();
      if (state.collapsedFolders.has(folder.id)) {
        state.collapsedFolders.delete(folder.id);
      } else {
        state.collapsedFolders.add(folder.id);
      }
      saveCollapsedFolders();
      renderFolderList();
    };
  }

  item.addEventListener('dragstart', (e) => {
    draggedFolderId = folder.id;
    e.dataTransfer.setData('text/plain', String(folder.id));
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => item.classList.add('dragging'), 0);
  });

  item.addEventListener('dragend', () => {
    item.classList.remove('dragging');
    listEl.querySelectorAll('.folder-item').forEach(el => {
      el.classList.remove('drag-over-top', 'drag-over-bottom', 'drag-over-inside', 'dragging');
    });
    draggedFolderId = null;
  });

  item.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!draggedFolderId || draggedFolderId === folder.id) return;
    if (getDescendantFolderIds(draggedFolderId).has(folder.id)) return;
    e.dataTransfer.dropEffect = 'move';

    const rect = item.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / rect.height;
    item.classList.toggle('drag-over-top', relY < 0.28);
    item.classList.toggle('drag-over-inside', relY >= 0.28 && relY <= 0.72);
    item.classList.toggle('drag-over-bottom', relY > 0.72);
  });

  item.addEventListener('dragleave', (e) => {
    if (!item.contains(e.relatedTarget)) {
      item.classList.remove('drag-over-top', 'drag-over-bottom', 'drag-over-inside');
    }
  });

  item.addEventListener('drop', async (e) => {
    e.preventDefault();
    const rect = item.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / rect.height;
    const dropZone = relY < 0.28 ? 'top' : (relY > 0.72 ? 'bottom' : 'inside');
    item.classList.remove('drag-over-top', 'drag-over-bottom', 'drag-over-inside');

    const sourceId = Number(e.dataTransfer.getData('text/plain') || draggedFolderId);
    const targetId = Number(folder.id);
    if (!sourceId || sourceId === targetId) return;
    if (getDescendantFolderIds(sourceId).has(targetId)) {
      showToast("Impossible de déplacer un dossier dans l'un de ses sous-dossiers.", "warning");
      return;
    }

    const sourceFolder = state.folders.find(f => f.id === sourceId);
    const targetFolder = state.folders.find(f => f.id === targetId);
    if (!sourceFolder || !targetFolder) return;

    if (dropZone === 'inside') {
      const prevParent = sourceFolder.parent_id;
      sourceFolder.parent_id = targetId;
      state.collapsedFolders.delete(targetId);
      saveCollapsedFolders();
      renderFolders();

      const updated = await api(`/api/folders/${sourceId}`, 'PUT', { parent_id: targetId });
      if (!updated || !Object.prototype.hasOwnProperty.call(updated, 'parent_id')) {
        sourceFolder.parent_id = prevParent;
        renderFolders();
        showToast(
          !updated
            ? "Erreur lors du déplacement du dossier."
            : "Redémarrez complètement ToDoList après la mise à jour pour activer les sous-dossiers.",
          !updated ? "error" : "warning",
          5500
        );
      } else {
        showToast(`"${sourceFolder.name}" placé dans "${targetFolder.name}".`, "success");
      }
      return;
    }

    const prevParent = sourceFolder.parent_id;
    const newParent = targetFolder.parent_id ?? null;
    const parentChanged = (prevParent ?? null) !== newParent;

    const fromIndex = state.folders.findIndex(f => f.id === sourceId);
    const toIndex = state.folders.findIndex(f => f.id === targetId);
    if (fromIndex === -1 || toIndex === -1) return;

    let insertIndex = dropZone === 'top' ? toIndex : toIndex + 1;
    if (fromIndex < insertIndex) insertIndex--;

    const [movedFolder] = state.folders.splice(fromIndex, 1);
    movedFolder.parent_id = newParent;
    state.folders.splice(insertIndex, 0, movedFolder);
    renderFolders();

    if (parentChanged) {
      const updated = await api(`/api/folders/${sourceId}`, 'PUT', { parent_id: newParent });
      if (!updated) {
        movedFolder.parent_id = prevParent;
        renderFolders();
        showToast("Erreur lors du changement de dossier parent.", "error");
        return;
      }
    }
    await api('/api/folders/reorder', 'POST', {
      folder_ids: state.folders.map(f => f.id)
    });
  });

  item.querySelector('.add-subfolder-btn').onclick = (e) => {
    e.stopPropagation();
    openAddFolderModal(folder.id);
  };

  item.querySelector('.edit-folder-btn').onclick = (e) => {
    e.stopPropagation();
    openEditFolderModal(folder.id);
  };

  item.querySelector('.delete-folder-btn').onclick = (e) => {
    e.stopPropagation();
    deleteFolder(folder.id);
  };

  targetEl.appendChild(item);

  if (hasChildren && !isCollapsed) {
    children.forEach(child => renderFolderNodeInSidebar(child, depth + 1, targetEl, listEl, treeCtx));
  }
}

export function renderFolderList() {
  const list = document.getElementById('folder-list');
  if (!list) return;

  list.innerHTML = '';

  const treeCtx = buildFolderTreeContext();
  const fragment = document.createDocumentFragment();
  const renderedIds = new Set();
  const rootFolders = treeCtx.childrenByParent.get(null) || [];

  const collectAndRender = (folder, depth) => {
    if (renderedIds.has(folder.id)) return;
    renderedIds.add(folder.id);
    renderFolderNodeInSidebar(folder, depth, fragment, list, treeCtx);
  };

  rootFolders.forEach(folder => collectAndRender(folder, 0));

  state.folders.forEach(folder => {
    const pid = folder.parent_id;
    if (pid && !treeCtx.folderIds.has(Number(pid)) && !renderedIds.has(folder.id)) {
      collectAndRender(folder, 0);
    }
  });

  list.appendChild(fragment);
}

export function renderFolderBreadcrumb() {
  const container = document.getElementById('folder-breadcrumb');
  if (!container) return;

  if (typeof state.currentView !== 'number') {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  const path = getFolderPath(state.currentView);
  if (path.length <= 1) {
    container.innerHTML = '';
    container.classList.add('hidden');
    return;
  }

  container.innerHTML = '';
  container.classList.remove('hidden');

  const rootBtn = document.createElement('button');
  rootBtn.type = 'button';
  rootBtn.className = 'breadcrumb-item';
  rootBtn.innerHTML = `${renderIcon('orgchart')} <span>Organigramme</span>`;
  rootBtn.onclick = () => selectOrgChartView();
  container.appendChild(rootBtn);

  path.forEach((f, idx) => {
    const sep = document.createElement('span');
    sep.className = 'breadcrumb-sep';
    sep.textContent = '/';
    container.appendChild(sep);

    const isLast = idx === path.length - 1;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `breadcrumb-item ${isLast ? 'current' : ''}`;
    btn.innerHTML = `${renderIcon(f.icon)} <span>${escapeHtml(f.name)}</span>`;
    if (!isLast) {
      btn.onclick = () => selectFolderView(f.id);
    }
    container.appendChild(btn);
  });
}

export function renderSubfolderStrip() {
  const strip = document.getElementById('subfolder-strip');
  if (!strip) return;

  if (typeof state.currentView !== 'number') {
    strip.innerHTML = '';
    strip.classList.add('hidden');
    return;
  }

  const currentFolder = state.folders.find(f => f.id === state.currentView);
  if (!currentFolder) {
    strip.classList.add('hidden');
    return;
  }

  const children = getChildFolders(currentFolder.id);
  strip.innerHTML = '';
  strip.classList.remove('hidden');

  const headerRow = document.createElement('div');
  headerRow.className = 'subfolder-strip-header';

  const leftTitle = document.createElement('div');
  leftTitle.className = 'subfolder-strip-title';
  leftTitle.innerHTML = `${renderIcon('layers')} <span>Sous-dossiers (${children.length})</span>`;
  headerRow.appendChild(leftTitle);

  const rightControls = document.createElement('div');
  rightControls.className = 'subfolder-strip-actions';

  if (children.length > 0) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = `btn btn-secondary btn-xs subfolder-include-toggle ${state.includeSubfolderTasks ? 'active' : ''}`;
    toggleBtn.title = "Afficher aussi les tâches des sous-dossiers dans la liste ci-dessous";
    toggleBtn.innerHTML = `${renderIcon('check-square')} <span>${state.includeSubfolderTasks ? 'Sous-dossiers inclus' : 'Inclure sous-dossiers'}</span>`;
    toggleBtn.onclick = () => {
      state.includeSubfolderTasks = !state.includeSubfolderTasks;
      localStorage.setItem('todolist_include_subfolders', state.includeSubfolderTasks ? '1' : '0');
      renderSubfolderStrip();
      renderCounters();
      updateProgress();
      renderTasks();
    };
    rightControls.appendChild(toggleBtn);
  }

  const addSubBtn = document.createElement('button');
  addSubBtn.type = 'button';
  addSubBtn.className = 'btn btn-secondary btn-xs';
  addSubBtn.innerHTML = `${renderIcon('folder-plus')} <span>Sous-dossier</span>`;
  addSubBtn.onclick = () => openAddFolderModal(currentFolder.id);
  rightControls.appendChild(addSubBtn);

  headerRow.appendChild(rightControls);
  strip.appendChild(headerRow);

  if (children.length > 0) {
    const treeCtx = buildFolderTreeContext();
    const cardsRow = document.createElement('div');
    cardsRow.className = 'subfolder-cards-row';

    children.forEach(sub => {
      const stats = treeCtx.statsByFolder.get(Number(sub.id)) || getFolderBranchStats(sub.id);
      const safeColor = safeHexColor(sub.color, '#6366f1');
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'subfolder-card';
      card.style.setProperty('--sub-accent', safeColor);
      card.innerHTML = `
        <div class="subfolder-card-top">
          <span class="subfolder-card-icon">${renderIcon(sub.icon)}</span>
          <span class="subfolder-card-name">${escapeHtml(sub.name)}</span>
          <span class="subfolder-card-count">${stats.branchPending}</span>
        </div>
        <div class="subfolder-card-bar">
          <div class="subfolder-card-bar-fill" style="width: ${stats.branchPercent}%;"></div>
        </div>
        <div class="subfolder-card-meta">
          <span>${stats.branchCompleted}/${stats.branchTotal} faites</span>
          ${stats.subfolderCount > 0 ? `<span>• +${stats.subfolderCount} sous-dossier${stats.subfolderCount > 1 ? 's' : ''}</span>` : ''}
        </div>
      `;
      card.onclick = () => selectFolderView(sub.id);
      cardsRow.appendChild(card);
    });

    strip.appendChild(cardsRow);
  }
}

export function renderCounters() {
  const countAll = document.getElementById('count-all');
  const countPending = document.getElementById('count-pending');
  const countCompleted = document.getElementById('count-completed');
  const countOrgchart = document.getElementById('count-orgchart');
  const tabCountAll = document.getElementById('tab-count-all');
  const tabCountPending = document.getElementById('tab-count-pending');
  const tabCountCompleted = document.getElementById('tab-count-completed');

  const total = state.tasks.length;
  let completed = 0;
  for (const t of state.tasks) {
    if (t.completed) completed++;
  }
  const pending = total - completed;

  if (countAll) countAll.textContent = total;
  if (countPending) countPending.textContent = pending;
  if (countCompleted) countCompleted.textContent = completed;
  if (countOrgchart) countOrgchart.textContent = state.folders.length;

  const viewTasks = getCurrentViewTasks();
  let viewCompleted = 0;
  for (const t of viewTasks) {
    if (t.completed) viewCompleted++;
  }
  if (tabCountAll) tabCountAll.textContent = viewTasks.length;
  if (tabCountPending) tabCountPending.textContent = viewTasks.length - viewCompleted;
  if (tabCountCompleted) tabCountCompleted.textContent = viewCompleted;
}

export function updateProgress() {
  const container = document.querySelector('.progress-container');
  const fill = document.getElementById('progress-fill');
  const text = document.getElementById('progress-text');
  const details = document.getElementById('progress-details');

  const viewTasks = getCurrentViewTasks();
  const total = viewTasks.length;
  const completed = viewTasks.filter(t => t.completed).length;
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;

  if (fill) fill.style.width = `${percent}%`;
  if (text) text.textContent = total > 0 && percent === 100 ? `Objectif atteint : 100%` : `Progression : ${percent}%`;
  if (details) details.textContent = `${completed} sur ${total} tâche${total > 1 ? 's' : ''} faite${completed > 1 ? 's' : ''}`;
  if (container) container.classList.toggle('progress-complete', total > 0 && percent === 100);
}

export function updateHeaderWeeklyState() {
  const badge = document.getElementById('folder-weekly-badge');
  const resetBtn = document.getElementById('folder-reset-btn');

  if (typeof state.currentView === 'number') {
    const currentFolder = state.folders.find(f => f.id === state.currentView);
    if (currentFolder && currentFolder.auto_reset_weekly) {
      if (badge) badge.classList.remove('hidden');
      if (resetBtn) resetBtn.classList.remove('hidden');
      return;
    }
  }
  if (badge) badge.classList.add('hidden');
  if (resetBtn) resetBtn.classList.add('hidden');
}

export function selectOrgChartView() {
  state.currentView = 'orgchart';
  document.querySelectorAll('.quick-views .nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === 'orgchart');
  });
  renderFolderList();

  const title = document.getElementById('current-title');
  const subtitle = document.getElementById('current-subtitle');
  if (title) title.innerHTML = `${renderIcon('orgchart')} <span>Organigramme des Dossiers</span>`;
  if (subtitle) subtitle.textContent = "Visualisez, créez et réorganisez vos dossiers et sous-dossiers par glisser-déposer";

  setTaskViewVisibility(true);
  applyActiveBackground();
  renderCounters();
  updateHeaderWeeklyState();
  renderFolderBreadcrumb();
  renderOrgChart(true);
}

export function selectQuickView(viewName) {
  if (viewName === 'orgchart') {
    selectOrgChartView();
    return;
  }

  state.currentView = viewName;
  document.querySelectorAll('.quick-views .nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  renderFolderList();

  const title = document.getElementById('current-title');
  const subtitle = document.getElementById('current-subtitle');

  if (viewName === 'all') {
    if (title) title.textContent = "Toutes les tâches";
    if (subtitle) subtitle.textContent = "Vue d'ensemble de toutes vos activités";
  } else if (viewName === 'pending') {
    if (title) title.textContent = "Tâches à faire";
    if (subtitle) subtitle.textContent = "Concentrez-vous sur vos priorités actuelles";
  } else if (viewName === 'completed') {
    if (title) title.textContent = "Tâches terminées";
    if (subtitle) subtitle.textContent = "Historique de vos accomplissements";
  }

  setTaskViewVisibility(false);
  applyActiveBackground();
  renderCounters();
  renderFolderBreadcrumb();
  renderSubfolderStrip();
  renderTasks();
  updateProgress();
  updateHeaderWeeklyState();
}

export function selectFolderView(folderId) {
  state.currentView = folderId;
  document.querySelectorAll('.quick-views .nav-item').forEach(btn => btn.classList.remove('active'));

  const path = getFolderPath(folderId);
  path.slice(0, -1).forEach(anc => state.collapsedFolders.delete(anc.id));
  saveCollapsedFolders();

  renderFolderList();

  const folder = state.folders.find(f => f.id === folderId);
  const title = document.getElementById('current-title');
  const subtitle = document.getElementById('current-subtitle');

  if (folder) {
    if (title) {
      title.innerHTML = `${renderIcon(folder.icon)} <span>${escapeHtml(folder.name)}</span>`;
    }
    if (subtitle) {
      subtitle.textContent = folder.auto_reset_weekly
        ? `Dossier hebdomadaire (se remet à l'état initial après 7 jours)`
        : `Dossier de tâches`;
    }
    syncFolderDropdownToView(folder.id);
  }

  setTaskViewVisibility(false);
  applyActiveBackground();
  renderCounters();
  renderFolderBreadcrumb();
  renderSubfolderStrip();
  renderTasks();
  updateProgress();
  updateHeaderWeeklyState();
}

export async function deleteFolder(folderId) {
  const folder = state.folders.find(f => f.id === folderId);
  if (!folder) return;

  const descendants = getDescendantFolderIds(folderId);
  const allFolderIds = new Set([folderId, ...descendants]);
  const taskCount = state.tasks.filter(t => allFolderIds.has(t.folder_id)).length;

  let msg;
  if (descendants.size > 0) {
    msg = `Ce dossier contient ${descendants.size} sous-dossier(s) et ${taskCount} tâche(s). Tout supprimer définitivement ?`;
  } else if (taskCount > 0) {
    msg = `Ce dossier contient ${taskCount} tâche(s). Supprimer définitivement le dossier et TOUTES ses tâches associées ?`;
  } else {
    msg = `Voulez-vous vraiment supprimer définitivement le dossier "${folder.name}" ?`;
  }

  const confirmed = await showConfirmDialog({
    title: "Supprimer le dossier",
    message: msg,
    confirmText: "Supprimer",
    cancelText: "Annuler",
    isDanger: true,
    icon: "trash"
  });

  if (!confirmed) return;

  const prevFolders = [...state.folders];
  const prevTasks = [...state.tasks];
  const prevView = state.currentView;

  state.folders = state.folders.filter(f => !allFolderIds.has(f.id));
  state.tasks = state.tasks.filter(t => !allFolderIds.has(t.folder_id));

  if (typeof state.currentView === 'number' && allFolderIds.has(state.currentView)) {
    selectQuickView('all');
  } else {
    renderFolders();
    if (state.currentView !== 'orgchart') renderTasks();
  }

  const res = await api(`/api/folders/${folderId}`, 'DELETE');
  if (!res) {
    state.folders = prevFolders;
    state.tasks = prevTasks;
    state.currentView = prevView;
    renderFolders();
    if (state.currentView !== 'orgchart') renderTasks();
    showToast("Erreur lors de la suppression du dossier. Action annulée.", "error");
  } else {
    showToast(`Dossier "${folder.name}" supprimé.`, "info");
  }
}

export async function resetCurrentFolderWeek() {
  const currentViewNum = Number(state.currentView);
  if (isNaN(currentViewNum) || currentViewNum <= 0) return;
  const folder = state.folders.find(f => Number(f.id) === currentViewNum);
  if (!folder) return;

  const confirmed = await showConfirmDialog({
    title: "Réinitialiser la semaine",
    message: `Remettre toutes les tâches du dossier "${folder.name}" à l'état initial (non faites, 0%) pour la nouvelle semaine ?`,
    confirmText: "Réinitialiser",
    cancelText: "Annuler",
    isDanger: false,
    icon: "repeat"
  });

  if (!confirmed) return;

  const res = await api(`/api/folders/${folder.id}/reset`, 'POST');
  if (res && res.success) {
    state.tasks.forEach(t => {
      if (t.folder_id === folder.id) {
        t.completed = 0;
        t.progress = 0;
      }
    });
    renderFolders();
    renderTasks();
    showToast(`Dossier "${folder.name}" réinitialisé pour la semaine.`, "success");
  } else {
    showToast("Impossible de réinitialiser ce dossier.", "error");
  }
}
