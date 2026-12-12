/**
 * Composant Organigramme interactif pour visualiser et organiser
 * la hiérarchie des dossiers et sous-dossiers.
 * Moteur canvas fluide (Pointer Events + rAF + zoom centré sur le pointeur).
 */

import {
  state,
  escapeHtml,
  safeHexColor,
  getChildFolders,
  getDescendantFolderIds,
  getFolderBranchStats,
  saveOrgchartCollapsed
} from '../state.js';
import { api } from '../api.js';
import { renderIcon } from '../icons.js';
import { renderFolders, selectFolderView, deleteFolder } from './folders.js';
import { openAddFolderModal, openEditFolderModal, showToast } from './modals.js';

let zoomLevel = 1;
let panX = 0;
let panY = 0;
let isPanning = false;
let activePointerId = null;
let panStartX = 0;
let panStartY = 0;
let spacePressed = false;
let draggedOrgFolderId = null;
let lastDragEndAt = 0;
let rafId = null;
let smoothTimer = null;
let hasInitializedView = false;

function clampPan(nextX, nextY) {
  const viewport = document.getElementById('orgchart-viewport');
  const stage = document.getElementById('orgchart-stage');
  if (!viewport || !stage) return { x: nextX, y: nextY };

  const vw = viewport.clientWidth || 800;
  const vh = viewport.clientHeight || 500;
  const sw = (stage.offsetWidth || 300) * zoomLevel;
  const sh = (stage.offsetHeight || 200) * zoomLevel;
  const margin = 120;

  const minX = margin - sw;
  const maxX = vw - margin;
  const minY = margin - sh;
  const maxY = vh - margin;

  return {
    x: Math.min(maxX, Math.max(minX, nextX)),
    y: Math.min(maxY, Math.max(minY, nextY))
  };
}

function applyCanvasTransform(smooth = false) {
  const viewport = document.getElementById('orgchart-viewport');
  const stage = document.getElementById('orgchart-stage');
  const zoomLabel = document.getElementById('orgchart-zoom-label');

  if (stage) {
    if (smooth) {
      stage.classList.add('smooth-transform');
      if (smoothTimer) clearTimeout(smoothTimer);
      smoothTimer = setTimeout(() => {
        stage.classList.remove('smooth-transform');
      }, 200);
    } else {
      stage.classList.remove('smooth-transform');
    }
    stage.style.transform = `translate3d(${Math.round(panX)}px, ${Math.round(panY)}px, 0) scale(${zoomLevel})`;
  }

  if (viewport) {
    const gridStep = Math.max(12, Math.round(22 * zoomLevel));
    viewport.style.backgroundSize = `${gridStep}px ${gridStep}px`;
    viewport.style.backgroundPosition = `${Math.round(panX)}px ${Math.round(panY)}px`;
  }

  if (zoomLabel) {
    zoomLabel.textContent = `${Math.round(zoomLevel * 100)}%`;
  }
}

function scheduleCanvasTransform() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    applyCanvasTransform(false);
  });
}

function zoomAtClientPoint(nextZoom, clientX = null, clientY = null, smooth = false) {
  const viewport = document.getElementById('orgchart-viewport');
  const clampedZoom = Math.min(1.6, Math.max(0.4, Number(nextZoom.toFixed(2))));
  if (!viewport) {
    zoomLevel = clampedZoom;
    applyCanvasTransform(smooth);
    return;
  }

  const rect = viewport.getBoundingClientRect();
  const anchorX = clientX !== null ? (clientX - rect.left) : (rect.width / 2);
  const anchorY = clientY !== null ? (clientY - rect.top) : (rect.height / 2);

  const worldX = (anchorX - panX) / zoomLevel;
  const worldY = (anchorY - panY) / zoomLevel;

  zoomLevel = clampedZoom;
  const clamped = clampPan(anchorX - worldX * zoomLevel, anchorY - worldY * zoomLevel);
  panX = clamped.x;
  panY = clamped.y;
  applyCanvasTransform(smooth);
}

export function resetOrgChartViewport(smooth = false) {
  const viewport = document.getElementById('orgchart-viewport');
  const stage = document.getElementById('orgchart-stage');
  if (!viewport || !stage) {
    zoomLevel = 1;
    panX = 0;
    panY = 0;
    applyCanvasTransform(smooth);
    return;
  }

  const vw = viewport.clientWidth;
  const vh = viewport.clientHeight;
  const sw = stage.offsetWidth;
  const sh = stage.offsetHeight;

  if (!vw || !vh || !sw || !sh) {
    zoomLevel = 1;
    panX = 32;
    panY = 32;
    applyCanvasTransform(false);
    return;
  }

  const paddingX = 64;
  const paddingY = 64;
  const fitScale = Math.min(
    1,
    (vw - paddingX) / sw,
    (vh - paddingY) / sh
  );
  zoomLevel = Math.min(1, Math.max(0.45, Number(fitScale.toFixed(2))));

  const scaledW = sw * zoomLevel;
  const scaledH = sh * zoomLevel;
  panX = Math.round((vw - scaledW) / 2);
  panY = scaledH < vh - 64 ? Math.round((vh - scaledH) / 2) : 32;
  hasInitializedView = true;
  applyCanvasTransform(smooth);
}

export function setOrgChartZoom(nextZoom) {
  zoomAtClientPoint(nextZoom, null, null, true);
}

function stopPanning(viewport) {
  if (!isPanning) return;
  if (viewport && activePointerId !== null && viewport.hasPointerCapture?.(activePointerId)) {
    try {
      viewport.releasePointerCapture(activePointerId);
    } catch {
      // ignore release errors
    }
  }
  isPanning = false;
  activePointerId = null;
  viewport?.classList.remove('panning');
}

export function initOrgChartUI() {
  const viewport = document.getElementById('orgchart-viewport');
  const addRootBtn = document.getElementById('orgchart-add-root-btn');
  const orientVertBtn = document.getElementById('orgchart-orient-vertical');
  const orientHorizBtn = document.getElementById('orgchart-orient-horizontal');
  const zoomInBtn = document.getElementById('orgchart-zoom-in');
  const zoomOutBtn = document.getElementById('orgchart-zoom-out');
  const zoomResetBtn = document.getElementById('orgchart-zoom-reset');
  const expandAllBtn = document.getElementById('orgchart-expand-all');
  const collapseAllBtn = document.getElementById('orgchart-collapse-all');

  if (addRootBtn) {
    addRootBtn.addEventListener('click', () => openAddFolderModal(null));
  }

  const syncOrientationButtons = () => {
    const isHoriz = state.orgchartOrientation === 'horizontal';
    orientVertBtn?.classList.toggle('active', !isHoriz);
    orientHorizBtn?.classList.toggle('active', isHoriz);
    const treeRoot = document.getElementById('orgchart-tree');
    if (treeRoot) {
      treeRoot.classList.toggle('horizontal', isHoriz);
      treeRoot.classList.toggle('vertical', !isHoriz);
    }
  };

  if (orientVertBtn) {
    orientVertBtn.addEventListener('click', () => {
      state.orgchartOrientation = 'vertical';
      localStorage.setItem('todolist_orgchart_orientation', 'vertical');
      syncOrientationButtons();
      requestAnimationFrame(() => resetOrgChartViewport(true));
    });
  }

  if (orientHorizBtn) {
    orientHorizBtn.addEventListener('click', () => {
      state.orgchartOrientation = 'horizontal';
      localStorage.setItem('todolist_orgchart_orientation', 'horizontal');
      syncOrientationButtons();
      requestAnimationFrame(() => resetOrgChartViewport(true));
    });
  }

  if (zoomInBtn) zoomInBtn.addEventListener('click', () => setOrgChartZoom(zoomLevel + 0.12));
  if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => setOrgChartZoom(zoomLevel - 0.12));
  if (zoomResetBtn) zoomResetBtn.addEventListener('click', () => resetOrgChartViewport(true));

  if (expandAllBtn) {
    expandAllBtn.addEventListener('click', () => {
      state.orgchartCollapsed.clear();
      saveOrgchartCollapsed();
      renderOrgChart();
      requestAnimationFrame(() => resetOrgChartViewport(true));
    });
  }

  if (collapseAllBtn) {
    collapseAllBtn.addEventListener('click', () => {
      state.folders.forEach(f => {
        if (getChildFolders(f.id).length > 0) {
          state.orgchartCollapsed.add(f.id);
        }
      });
      saveOrgchartCollapsed();
      renderOrgChart();
      requestAnimationFrame(() => resetOrgChartViewport(true));
    });
  }

  // Espace maintenu pour déplacer la vue même au-dessus des cartes
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && state.currentView === 'orgchart') {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        spacePressed = true;
        viewport?.classList.add('space-pan');
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spacePressed = false;
      viewport?.classList.remove('space-pan');
    }
  });

  window.addEventListener('blur', () => {
    spacePressed = false;
    viewport?.classList.remove('space-pan');
    stopPanning(viewport);
  });

  if (viewport) {
    viewport.addEventListener('pointerdown', (e) => {
      const isMiddle = e.button === 1;
      const isLeft = e.button === 0;
      if (!isLeft && !isMiddle) return;

      const onInteractive = Boolean(e.target.closest('.org-node-card') || e.target.closest('button'));
      if (onInteractive && !isMiddle && !spacePressed) return;

      e.preventDefault();
      isPanning = true;
      activePointerId = e.pointerId;
      panStartX = e.clientX - panX;
      panStartY = e.clientY - panY;
      viewport.classList.add('panning');
      try {
        viewport.setPointerCapture(e.pointerId);
      } catch {
        // fallback if capture unsupported
      }
    });

    viewport.addEventListener('pointermove', (e) => {
      if (!isPanning || (activePointerId !== null && e.pointerId !== activePointerId)) return;
      const clamped = clampPan(e.clientX - panStartX, e.clientY - panStartY);
      panX = clamped.x;
      panY = clamped.y;
      scheduleCanvasTransform();
    });

    viewport.addEventListener('pointerup', (e) => {
      if (activePointerId === null || e.pointerId === activePointerId) {
        stopPanning(viewport);
      }
    });

    viewport.addEventListener('pointercancel', () => {
      stopPanning(viewport);
    });

    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const step = e.deltaY < 0 ? 0.1 : -0.1;
        zoomAtClientPoint(zoomLevel + step, e.clientX, e.clientY, false);
      } else {
        const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY;
        const clamped = clampPan(panX - dx, panY - dy);
        panX = clamped.x;
        panY = clamped.y;
        scheduleCanvasTransform();
      }
    }, { passive: false });
  }

  syncOrientationButtons();
}

async function moveFolderInOrgChart(sourceId, targetParentId) {
  if (!sourceId) return;
  const folder = state.folders.find(f => f.id === sourceId);
  if (!folder) return;

  const normalizedCurrentParent = folder.parent_id ?? null;
  const normalizedTarget = targetParentId ?? null;
  if (normalizedCurrentParent === normalizedTarget) return;

  if (normalizedTarget === sourceId) {
    showToast("Un dossier ne peut pas être placé dans lui-même.", "warning");
    return;
  }

  if (normalizedTarget !== null && getDescendantFolderIds(sourceId).has(normalizedTarget)) {
    showToast("Impossible de déplacer un dossier dans l'un de ses propres sous-dossiers.", "warning");
    return;
  }

  const prevParent = folder.parent_id;
  folder.parent_id = normalizedTarget;
  if (normalizedTarget !== null) {
    state.orgchartCollapsed.delete(normalizedTarget);
    saveOrgchartCollapsed();
  }
  renderFolders();
  renderOrgChart();

  const updated = await api(`/api/folders/${sourceId}`, 'PUT', { parent_id: normalizedTarget });
  if (!updated || !Object.prototype.hasOwnProperty.call(updated, 'parent_id')) {
    folder.parent_id = prevParent;
    renderFolders();
    renderOrgChart();
    showToast(
      !updated
        ? "Erreur lors du déplacement du dossier."
        : "Redémarrez complètement ToDoList après la mise à jour pour activer les sous-dossiers.",
      !updated ? "error" : "warning",
      5500
    );
  } else {
    const idx = state.folders.findIndex(f => f.id === sourceId);
    if (idx !== -1) state.folders[idx] = updated;
    const targetName = normalizedTarget
      ? (state.folders.find(f => f.id === normalizedTarget)?.name || 'dossier')
      : 'Racine';
    showToast(`"${folder.name}" déplacé dans ${targetName}.`, "success");
    renderFolders();
    renderOrgChart();
  }
}

function buildFolderNodeElement(folder, depth) {
  const li = document.createElement('li');
  li.className = 'org-tree-item';

  const children = getChildFolders(folder.id);
  const hasChildren = children.length > 0;
  const isCollapsed = state.orgchartCollapsed.has(folder.id);
  const stats = getFolderBranchStats(folder.id);
  const safeColor = safeHexColor(folder.color, '#6366f1');

  const card = document.createElement('div');
  card.className = `org-node-card ${hasChildren ? 'has-children' : ''}`;
  card.setAttribute('draggable', 'true');
  card.dataset.folderId = String(folder.id);
  card.style.setProperty('--node-accent', safeColor);

  const weeklyIcon = folder.auto_reset_weekly
    ? `<span class="org-node-badge-weekly" title="Réinitialisation hebdomadaire">${renderIcon('repeat')}</span>`
    : '';

  const subMeta = stats.subfolderCount > 0
    ? `<span class="org-node-subcount" title="Nombre total de sous-dossiers">${renderIcon('layers')} ${stats.subfolderCount} sous-dossier${stats.subfolderCount > 1 ? 's' : ''}</span>`
    : '';

  const statsLabel = stats.subfolderCount > 0
    ? `${stats.branchCompleted}/${stats.branchTotal} faites (branche)`
    : `${stats.directCompleted}/${stats.directTotal} faites`;

  const collapseBtnHtml = hasChildren
    ? `<button type="button" class="org-collapse-btn" title="${isCollapsed ? 'Déplier la branche' : 'Replier la branche'}" draggable="false">
         ${renderIcon(isCollapsed ? 'chevron-right' : 'chevron-down')}
         ${isCollapsed ? `<span>+${stats.subfolderCount}</span>` : ''}
       </button>`
    : '';

  card.innerHTML = `
    <div class="org-node-accent-bar"></div>
    <div class="org-node-header">
      <div class="org-node-identity">
        <span class="org-node-icon">${renderIcon(folder.icon)}</span>
        <span class="org-node-title" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
        ${weeklyIcon}
      </div>
      <div class="org-node-actions">
        <button type="button" class="icon-btn org-btn-add-sub" title="Créer un sous-dossier dans ${escapeHtml(folder.name)}" draggable="false">${renderIcon('folder-plus')}</button>
        <button type="button" class="icon-btn org-btn-edit" title="Modifier le dossier" draggable="false">${renderIcon('edit')}</button>
        <button type="button" class="icon-btn org-btn-delete" title="Supprimer le dossier" draggable="false">${renderIcon('trash')}</button>
      </div>
    </div>
    <div class="org-node-metrics">
      <div class="org-node-stats-row">
        <span>${statsLabel}</span>
        <strong>${stats.branchPercent}%</strong>
      </div>
      <div class="org-node-progress-track">
        <div class="org-node-progress-fill" style="width: ${stats.branchPercent}%;"></div>
      </div>
      <div class="org-node-footer-row">
        <span class="org-node-pending ${stats.branchPending === 0 ? 'all-done' : ''}">
          ${stats.branchPending > 0 ? `${stats.branchPending} à faire` : 'À jour ✓'}
        </span>
        ${subMeta}
      </div>
    </div>
    ${collapseBtnHtml}
  `;

  card.addEventListener('click', (e) => {
    if (e.target.closest('button') || spacePressed) return;
    if (Date.now() - lastDragEndAt < 250) return;
    selectFolderView(folder.id);
  });

  card.querySelector('.org-btn-add-sub').onclick = (e) => {
    e.stopPropagation();
    openAddFolderModal(folder.id);
  };

  card.querySelector('.org-btn-edit').onclick = (e) => {
    e.stopPropagation();
    openEditFolderModal(folder.id);
  };

  card.querySelector('.org-btn-delete').onclick = (e) => {
    e.stopPropagation();
    deleteFolder(folder.id);
  };

  const collapseBtn = card.querySelector('.org-collapse-btn');
  if (collapseBtn) {
    collapseBtn.onclick = (e) => {
      e.stopPropagation();
      if (state.orgchartCollapsed.has(folder.id)) {
        state.orgchartCollapsed.delete(folder.id);
      } else {
        state.orgchartCollapsed.add(folder.id);
      }
      saveOrgchartCollapsed();
      renderOrgChart();
    };
  }

  card.addEventListener('dragstart', (e) => {
    if (spacePressed) {
      e.preventDefault();
      return;
    }
    stopPanning(document.getElementById('orgchart-viewport'));
    draggedOrgFolderId = folder.id;
    e.dataTransfer.setData('text/plain', String(folder.id));
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });

  card.addEventListener('dragend', () => {
    lastDragEndAt = Date.now();
    card.classList.remove('dragging');
    document.querySelectorAll('.org-node-card.drop-target').forEach(el => el.classList.remove('drop-target'));
    draggedOrgFolderId = null;
  });

  card.addEventListener('dragover', (e) => {
    if (!draggedOrgFolderId || draggedOrgFolderId === folder.id) return;
    if (getDescendantFolderIds(draggedOrgFolderId).has(folder.id)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    card.classList.add('drop-target');
  });

  card.addEventListener('dragleave', (e) => {
    if (!card.contains(e.relatedTarget)) {
      card.classList.remove('drop-target');
    }
  });

  card.addEventListener('drop', async (e) => {
    e.preventDefault();
    lastDragEndAt = Date.now();
    card.classList.remove('drop-target');
    const sourceId = Number(e.dataTransfer.getData('text/plain') || draggedOrgFolderId);
    if (!sourceId || sourceId === folder.id) return;
    await moveFolderInOrgChart(sourceId, folder.id);
  });

  li.appendChild(card);

  if (hasChildren && !isCollapsed) {
    const ul = document.createElement('ul');
    ul.className = 'org-tree-children';
    children.forEach(child => {
      ul.appendChild(buildFolderNodeElement(child, depth + 1));
    });
    li.appendChild(ul);
  }

  return li;
}

export function renderOrgChart(autoCenter = false) {
  const treeContainer = document.getElementById('orgchart-tree');
  if (!treeContainer) return;

  const isHoriz = state.orgchartOrientation === 'horizontal';
  treeContainer.className = `org-tree ${isHoriz ? 'horizontal' : 'vertical'}`;
  treeContainer.innerHTML = '';

  const totalTasks = state.tasks.length;
  const doneTasks = state.tasks.filter(t => t.completed).length;
  const globalPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;

  const rootUl = document.createElement('ul');
  rootUl.className = 'org-tree-root-list';

  const rootLi = document.createElement('li');
  rootLi.className = 'org-tree-item org-root-item';

  const rootCard = document.createElement('div');
  rootCard.className = 'org-node-card org-root-card';
  rootCard.innerHTML = `
    <div class="org-node-header">
      <div class="org-node-identity">
        <span class="org-node-icon root-icon">${renderIcon('orgchart')}</span>
        <div>
          <span class="org-node-title">Mon Espace ToDoList</span>
          <span class="org-root-subtitle">${state.folders.length} dossier${state.folders.length > 1 ? 's' : ''} • ${doneTasks}/${totalTasks} tâches (${globalPct}%)</span>
        </div>
      </div>
      <div class="org-node-actions always-visible">
        <button type="button" class="icon-btn org-btn-add-root" title="Créer un dossier racine">${renderIcon('folder-plus')}</button>
      </div>
    </div>
    <div class="org-node-progress-track">
      <div class="org-node-progress-fill root-fill" style="width: ${globalPct}%;"></div>
    </div>
  `;

  rootCard.querySelector('.org-btn-add-root').onclick = (e) => {
    e.stopPropagation();
    openAddFolderModal(null);
  };

  rootCard.addEventListener('dragover', (e) => {
    if (!draggedOrgFolderId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    rootCard.classList.add('drop-target');
  });

  rootCard.addEventListener('dragleave', (e) => {
    if (!rootCard.contains(e.relatedTarget)) {
      rootCard.classList.remove('drop-target');
    }
  });

  rootCard.addEventListener('drop', async (e) => {
    e.preventDefault();
    lastDragEndAt = Date.now();
    rootCard.classList.remove('drop-target');
    const sourceId = Number(e.dataTransfer.getData('text/plain') || draggedOrgFolderId);
    if (sourceId) {
      await moveFolderInOrgChart(sourceId, null);
    }
  });

  rootLi.appendChild(rootCard);

  const rootFolders = getChildFolders(null);
  if (rootFolders.length > 0) {
    const childrenUl = document.createElement('ul');
    childrenUl.className = 'org-tree-children';
    rootFolders.forEach(folder => {
      childrenUl.appendChild(buildFolderNodeElement(folder, 1));
    });
    rootLi.appendChild(childrenUl);
  } else {
    const emptyHint = document.createElement('div');
    emptyHint.className = 'org-empty-hint';
    emptyHint.innerHTML = `
      <p>Aucun dossier pour le moment. Créez votre premier dossier pour construire votre organigramme !</p>
      <button type="button" class="btn btn-primary btn-sm" id="org-empty-create-btn">${renderIcon('folder-plus')} Créer un dossier</button>
    `;
    emptyHint.querySelector('#org-empty-create-btn').onclick = () => openAddFolderModal(null);
    rootLi.appendChild(emptyHint);
  }

  rootUl.appendChild(rootLi);
  treeContainer.appendChild(rootUl);

  if (autoCenter || !hasInitializedView) {
    requestAnimationFrame(() => resetOrgChartViewport(false));
  } else {
    const clamped = clampPan(panX, panY);
    panX = clamped.x;
    panY = clamped.y;
    applyCanvasTransform(false);
  }
}
