/**
 * Composant de gestion et rendu des tâches.
 */

import { state, getCurrentViewTasks, escapeHtml, safeHexColor } from '../state.js';
import { api } from '../api.js';
import { renderCounters, updateProgress, renderFolders, renderFolderList, renderSubfolderStrip, selectFolderView } from './folders.js';
import { renderIcon } from '../icons.js';
import { showConfirmDialog, showNotificationDialog, openEditTaskModal, showToast } from './modals.js';

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

function parseLocalDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function formatDueDateBadge(dueDateStr, isCompleted) {
  const due = parseLocalDate(dueDateStr);
  if (!due) return '';

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((due - today) / (1000 * 60 * 60 * 24));

  let cls = 'task-meta-item';
  let label = due.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

  if (!isCompleted) {
    if (diffDays < 0) {
      cls += ' due-overdue';
      label = `En retard · ${label}`;
    } else if (diffDays === 0) {
      cls += ' due-today';
      label = "Aujourd'hui";
    } else if (diffDays === 1) {
      cls += ' due-soon';
      label = 'Demain';
    }
  }

  return `<span class="${cls}" title="Échéance : ${escapeHtml(dueDateStr)}">${renderIcon('calendar')} ${label}</span>`;
}

function sortTasksList(tasks) {
  const list = [...tasks];
  const sortBy = state.sortBy || 'default';

  if (sortBy === 'priority') {
    list.sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      const ra = PRIORITY_RANK[a.priority] ?? 2;
      const rb = PRIORITY_RANK[b.priority] ?? 2;
      if (ra !== rb) return ra - rb;
      return b.id - a.id;
    });
  } else if (sortBy === 'due_date') {
    list.sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date);
      if (a.due_date) return -1;
      if (b.due_date) return 1;
      return b.id - a.id;
    });
  } else if (sortBy === 'progress') {
    list.sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      const pa = a.has_progress ? (a.progress || 0) : (a.completed ? 100 : 0);
      const pb = b.has_progress ? (b.progress || 0) : (b.completed ? 100 : 0);
      if (pb !== pa) return pb - pa;
      return b.id - a.id;
    });
  } else if (sortBy === 'title') {
    list.sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      return (a.title || '').localeCompare(b.title || '', 'fr', { sensitivity: 'base' });
    });
  } else {
    list.sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1;
      return b.id - a.id;
    });
  }

  return list;
}

export function renderTasks() {
  const list = document.getElementById('task-list');
  const emptyState = document.getElementById('empty-state');
  const emptyTitle = document.getElementById('empty-title');
  const emptyDesc = document.getElementById('empty-desc');

  if (!list) return;

  let tasks = getCurrentViewTasks();

  if (state.currentFilter === 'pending') {
    tasks = tasks.filter(t => !t.completed);
  } else if (state.currentFilter === 'completed') {
    tasks = tasks.filter(t => t.completed);
  }

  if (state.searchQuery.trim()) {
    const q = state.searchQuery.toLowerCase();
    tasks = tasks.filter(t => (t.title || '').toLowerCase().includes(q));
  }

  tasks = sortTasksList(tasks);

  list.innerHTML = '';

  if (tasks.length === 0) {
    if (emptyState) emptyState.classList.remove('hidden');
    if (state.searchQuery.trim()) {
      if (emptyTitle) emptyTitle.textContent = "Aucun résultat";
      if (emptyDesc) emptyDesc.textContent = `Aucune tâche ne correspond à "${state.searchQuery}".`;
    } else if (state.currentFilter === 'completed') {
      if (emptyTitle) emptyTitle.textContent = "Aucune tâche terminée";
      if (emptyDesc) emptyDesc.textContent = "Vos tâches accomplies apparaîtront ici.";
    } else {
      if (emptyTitle) emptyTitle.textContent = "Tout est propre !";
      if (emptyDesc) emptyDesc.textContent = "Vous n'avez aucune tâche en cours dans cette liste.";
    }
    return;
  }

  if (emptyState) emptyState.classList.add('hidden');

  const folderById = new Map(state.folders.map(f => [f.id, f]));
  const fragment = document.createDocumentFragment();

  tasks.forEach(task => {
    const folder = folderById.get(task.folder_id);
    const item = document.createElement('li');
    const prioClass = !task.completed && (task.priority === 'urgent' || task.priority === 'high')
      ? ` prio-${task.priority}`
      : '';
    const safeTaskId = escapeHtml(String(task.id ?? ''));
    item.className = `task-item ${task.completed ? 'completed' : ''}${prioClass}`;
    item.id = `task-${safeTaskId}`;

    const dueDateHtml = formatDueDateBadge(task.due_date, Boolean(task.completed));

    let folderBadgeHtml = '';
    const safeFolderColor = safeHexColor(folder?.color, '#6366f1');
    const showFolderBadge = folder && (
      typeof state.currentView !== 'number' ||
      (state.includeSubfolderTasks && folder.id !== state.currentView)
    );
    if (showFolderBadge) {
      folderBadgeHtml = `
        <button type="button" class="folder-badge folder-badge-link" title="Ouvrir le dossier ${escapeHtml(folder.name)}">
          ${renderIcon(folder.icon)} ${escapeHtml(folder.name)}
        </button>
      `;
    }

    let priorityBadge = '';
    if (task.priority === 'urgent') {
      priorityBadge = `<span class="priority-badge priority-urgent">${renderIcon('alert-triangle')} Critique</span>`;
    } else if (task.priority === 'high') {
      priorityBadge = `<span class="priority-badge priority-high">${renderIcon('zap')} Haute</span>`;
    } else if (task.priority === 'low') {
      priorityBadge = `<span class="priority-badge priority-low">Basse</span>`;
    }

    let progressWidgetHtml = '';
    if (task.has_progress) {
      const parsedProg = task.completed ? 100 : parseInt(task.progress, 10);
      const currentProg = Number.isFinite(parsedProg) ? Math.min(100, Math.max(0, parsedProg)) : 0;
      progressWidgetHtml = `
        <div class="task-progress-box">
          <input 
            type="range" 
            class="task-progress-slider" 
            min="0" 
            max="100" 
            step="5"
            value="${currentProg}"
            style="--prog: ${currentProg}%;"
            id="prog-slider-${safeTaskId}"
            title="Ajustez la progression (100% = fait)"
          >
          <span class="task-progress-val" id="prog-val-${safeTaskId}">${currentProg}%</span>
          <div class="task-progress-btns">
            <button type="button" class="progress-quick-btn btn-step" title="+25%">+25%</button>
            <button type="button" class="progress-quick-btn btn-100" title="Marquer à 100% (Fait)">100%</button>
          </div>
        </div>
      `;
    }

    const toggleTypeIcon = task.has_progress ? renderIcon('check-square') : renderIcon('bar-chart');
    const toggleTypeTitle = task.has_progress
      ? 'Passer en case à cocher simple'
      : 'Ajouter une barre de progression';

    item.innerHTML = `
      <div class="checkbox-container">
        <input 
          type="checkbox" 
          class="task-checkbox" 
          id="chk-${safeTaskId}"
          ${task.completed ? 'checked' : ''} 
          title="Marquer comme ${task.completed ? 'à faire' : 'terminée'}"
        >
      </div>

      <div class="task-content">
        <span class="task-title" id="title-${safeTaskId}" title="Double-cliquez pour renommer rapidement">${escapeHtml(task.title)}</span>
        ${progressWidgetHtml}
        <div class="task-meta">
          ${folderBadgeHtml}
          ${priorityBadge}
          ${dueDateHtml}
        </div>
      </div>

      <div class="task-actions">
        <button class="icon-btn btn-toggle-type" title="${toggleTypeTitle}">${toggleTypeIcon}</button>
        <button class="icon-btn btn-edit-title" title="Modifier la tâche (titre, dossier, priorité, date)">${renderIcon('edit')}</button>
        <button class="icon-btn btn-delete-task" title="Supprimer la tâche">${renderIcon('trash')}</button>
      </div>
    `;

    const fBadge = item.querySelector('.folder-badge');
    if (fBadge && folder) {
      fBadge.style.borderLeft = `3px solid ${safeFolderColor}`;
      fBadge.onclick = (e) => {
        e.stopPropagation();
        selectFolderView(folder.id);
      };
    }

    const chk = item.querySelector('.task-checkbox');
    chk.onchange = () => toggleTaskStatus(task.id, chk.checked);

    const titleEl = item.querySelector('.task-title');
    titleEl.ondblclick = () => editTaskTitle(task.id);
    item.querySelector('.btn-edit-title').onclick = () => openEditTaskModal(task.id);
    item.querySelector('.btn-delete-task').onclick = () => deleteTask(task.id);
    item.querySelector('.btn-toggle-type').onclick = () => toggleTaskProgressType(task.id);

    if (task.has_progress) {
      const slider = item.querySelector('.task-progress-slider');
      slider.oninput = () => handleSliderLiveInput(task.id, slider.value);
      slider.onchange = () => handleTaskProgressChange(task.id, slider.value);

      item.querySelector('.btn-step').onclick = () => addProgressStep(task.id, 25);
      item.querySelector('.btn-100').onclick = () => handleTaskProgressChange(task.id, 100);
    }

    fragment.appendChild(item);
  });

  list.appendChild(fragment);
}

function refreshSidebarAndStats() {
  renderFolderList();
  renderSubfolderStrip();
  renderCounters();
  updateProgress();
}

export async function toggleTaskStatus(taskId, isCompleted) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return;

  const prevCompleted = task.completed;
  const prevProgress = task.progress;

  task.completed = isCompleted ? 1 : 0;
  if (task.has_progress) {
    task.progress = isCompleted ? 100 : 0;
    const slider = document.getElementById(`prog-slider-${taskId}`);
    const valText = document.getElementById(`prog-val-${taskId}`);
    if (slider) {
      slider.value = task.progress;
      slider.style.setProperty('--prog', `${task.progress}%`);
    }
    if (valText) valText.textContent = `${task.progress}%`;
  }

  const taskEl = document.getElementById(`task-${taskId}`);
  if (taskEl) taskEl.classList.toggle('completed', isCompleted);
  refreshSidebarAndStats();

  const updated = await api(`/api/tasks/${taskId}`, 'PUT', { completed: isCompleted });
  if (!updated) {
    task.completed = prevCompleted;
    task.progress = prevProgress;
    refreshSidebarAndStats();
    renderTasks();
    showToast("Erreur réseau : statut de la tâche non enregistré.", "error");
    return;
  }
  Object.assign(task, updated);
  renderTasks();
}

export function handleSliderLiveInput(taskId, value) {
  const num = parseInt(value, 10);
  const slider = document.getElementById(`prog-slider-${taskId}`);
  const valText = document.getElementById(`prog-val-${taskId}`);
  if (slider) slider.style.setProperty('--prog', `${num}%`);
  if (valText) valText.textContent = `${num}%`;

  const taskEl = document.getElementById(`task-${taskId}`);
  const chk = document.getElementById(`chk-${taskId}`);
  const isDone = num >= 100;

  if (taskEl) taskEl.classList.toggle('completed', isDone);
  if (chk) chk.checked = isDone;
}

export async function handleTaskProgressChange(taskId, value) {
  const num = parseInt(value, 10);
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return;

  const prevProgress = task.progress;
  const prevCompleted = task.completed;

  const isCompleted = num >= 100;
  task.progress = num;
  task.completed = isCompleted ? 1 : 0;
  refreshSidebarAndStats();

  const updated = await api(`/api/tasks/${taskId}`, 'PUT', { progress: num });
  if (!updated) {
    task.progress = prevProgress;
    task.completed = prevCompleted;
    refreshSidebarAndStats();
    renderTasks();
    showToast("Erreur réseau : progression non enregistrée.", "error");
    return;
  }
  Object.assign(task, updated);
  renderTasks();
}

export function addProgressStep(taskId, step = 25) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return;
  const current = task.completed ? 100 : (task.progress || 0);
  const next = Math.min(100, current + step);
  handleTaskProgressChange(taskId, next);
}

export async function toggleTaskProgressType(taskId) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return;

  const prevHasProgress = task.has_progress;
  const prevProgress = task.progress;

  const newHasProgress = task.has_progress ? 0 : 1;
  task.has_progress = newHasProgress;
  if (newHasProgress && task.progress === undefined) {
    task.progress = task.completed ? 100 : 0;
  }

  renderTasks();
  const updated = await api(`/api/tasks/${taskId}`, 'PUT', { has_progress: newHasProgress });
  if (!updated) {
    task.has_progress = prevHasProgress;
    task.progress = prevProgress;
    renderTasks();
    showToast("Erreur réseau : mode de suivi non modifié.", "error");
  }
}

export async function handleAddTask(e) {
  e.preventDefault();
  const input = document.getElementById('new-task-input');
  const folderSelect = document.getElementById('task-folder-select');
  const prioritySelect = document.getElementById('task-priority-select');
  const dueDateInput = document.getElementById('task-due-date');
  const typeSelect = document.getElementById('task-type-select');

  const title = input.value.trim();
  if (!title) return;

  let folderId = parseInt(folderSelect ? folderSelect.value : '', 10);

  // Si aucun dossier n'existe, créer automatiquement un dossier "Général"
  if (state.folders.length === 0) {
    try {
      const defaultFolder = await api('/api/folders', 'POST', {
        name: "Général",
        icon: "folder",
        color: "#4f46e5"
      });
      if (defaultFolder) {
        state.folders.push(defaultFolder);
        folderId = defaultFolder.id;
        if (folderSelect) folderSelect.value = String(folderId);
        renderFolders();
      }
    } catch (err) {
      console.error("Échec création automatique du dossier par défaut", err);
    }
  }

  const exists = state.folders.some(f => Number(f.id) === Number(folderId));
  if (!exists && state.folders.length > 0) {
    const currentNum = Number(state.currentView);
    if (!isNaN(currentNum) && state.folders.some(f => Number(f.id) === currentNum)) {
      folderId = currentNum;
    } else {
      folderId = state.folders[0].id;
    }
    if (folderSelect) folderSelect.value = String(folderId);
  }

  if (isNaN(folderId) || !folderId) {
    showNotificationDialog({
      title: "Dossier requis",
      message: "Veuillez d'abord créer un dossier avant d'ajouter une tâche.",
      icon: "alert"
    });
    return;
  }

  const priority = prioritySelect ? prioritySelect.value : 'normal';
  const dueDate = (dueDateInput && dueDateInput.value) ? dueDateInput.value : null;
  const hasProgress = (typeSelect && typeSelect.value === 'progress') ? 1 : 0;

  const newTask = await api('/api/tasks', 'POST', {
    title,
    folder_id: folderId,
    priority,
    due_date: dueDate,
    has_progress: hasProgress,
    progress: 0
  });

  if (newTask) {
    state.tasks.unshift(newTask);
    input.value = '';
    if (dueDateInput) dueDateInput.value = '';
    refreshSidebarAndStats();
    renderTasks();
    input.focus();
  } else {
    showToast("Erreur : impossible d'ajouter la tâche.", "error");
  }
}

export async function editTaskTitle(taskId) {
  const task = state.tasks.find(t => t.id === taskId);
  if (!task) return;

  const titleEl = document.getElementById(`title-${taskId}`);
  if (!titleEl || titleEl.querySelector('.edit-task-input')) return;

  const currentText = task.title;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = currentText;
  input.className = 'edit-task-input';
  input.style.cssText = 'width: 100%; padding: 4px 8px; border-radius: 4px; border: 1px solid var(--accent); background: var(--bg-primary); color: var(--text-primary); font-size: 1rem;';

  let cancelled = false;
  let finished = false;

  const finishEdit = async () => {
    if (finished) return;
    finished = true;

    if (cancelled) {
      titleEl.textContent = currentText;
      return;
    }

    const newTitle = input.value.trim();
    if (newTitle && newTitle !== currentText) {
      task.title = newTitle;
      titleEl.textContent = newTitle;
      const updated = await api(`/api/tasks/${taskId}`, 'PUT', { title: newTitle });
      if (!updated) {
        task.title = currentText;
        titleEl.textContent = currentText;
        showToast("Erreur : impossible de renommer la tâche.", "error");
      }
    } else {
      titleEl.textContent = currentText;
    }
  };

  input.onblur = finishEdit;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelled = true;
      finishEdit();
    }
  };

  titleEl.innerHTML = '';
  titleEl.appendChild(input);
  input.focus();
  input.select();
}

export async function deleteTask(taskId) {
  const confirmed = await showConfirmDialog({
    title: "Supprimer la tâche",
    message: "Voulez-vous vraiment supprimer définitivement cette tâche ?",
    confirmText: "Supprimer",
    cancelText: "Annuler",
    isDanger: true,
    icon: "trash"
  });
  if (!confirmed) return;

  const prevTasks = [...state.tasks];
  state.tasks = state.tasks.filter(t => t.id !== taskId);
  refreshSidebarAndStats();
  renderTasks();

  const res = await api(`/api/tasks/${taskId}`, 'DELETE');
  if (!res) {
    state.tasks = prevTasks;
    refreshSidebarAndStats();
    renderTasks();
    showToast("Erreur lors de la suppression de la tâche.", "error");
  }
}

export async function clearCompleted() {
  const currentViewNum = Number(state.currentView);
  const inFolder = typeof state.currentView === 'number' && !isNaN(currentViewNum) && currentViewNum > 0;
  const targetCompleted = inFolder
    ? state.tasks.filter(t => t.completed && t.folder_id === currentViewNum)
    : state.tasks.filter(t => t.completed);

  if (targetCompleted.length === 0) {
    await showNotificationDialog({
      title: "Nettoyage des tâches",
      message: inFolder
        ? "Aucune tâche terminée à nettoyer dans ce dossier !"
        : "Aucune tâche terminée à nettoyer !",
      icon: "info"
    });
    return;
  }

  const msg = inFolder
    ? `Supprimer définitivement les ${targetCompleted.length} tâche(s) terminée(s) de ce dossier ?`
    : `Supprimer définitivement les ${targetCompleted.length} tâche(s) terminée(s) de tous les dossiers ?`;

  const confirmed = await showConfirmDialog({
    title: "Nettoyer les tâches terminées",
    message: msg,
    confirmText: "Nettoyer",
    cancelText: "Annuler",
    isDanger: true,
    icon: "trash"
  });

  if (!confirmed) return;

  const prevTasks = [...state.tasks];
  const folderId = inFolder ? currentViewNum : null;
  if (inFolder) {
    state.tasks = state.tasks.filter(t => !(t.completed && t.folder_id === folderId));
  } else {
    state.tasks = state.tasks.filter(t => !t.completed);
  }

  refreshSidebarAndStats();
  renderTasks();

  const res = await api('/api/tasks/clear-completed', 'POST', { folder_id: folderId });
  if (!res) {
    state.tasks = prevTasks;
    refreshSidebarAndStats();
    renderTasks();
    showToast("Erreur lors du nettoyage des tâches terminées.", "error");
  } else {
    showToast(`${targetCompleted.length} tâche(s) terminée(s) nettoyée(s).`, "info");
  }
}
