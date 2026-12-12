/**
 * Composant de menus déroulants personnalisés (Custom Dropdowns).
 * - Rendu hiérarchique des dossiers et sous-dossiers.
 * - Navigation clavier complète (Flèches, Entrée, Échap).
 */

import { state, escapeHtml, getFlattenedFolderTree } from '../state.js';
import { renderIcon } from '../icons.js';

export function initCustomDropdowns() {
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.custom-dropdown')) {
      closeAllDropdowns();
    }
  });

  document.addEventListener('keydown', (e) => {
    const openDd = document.querySelector('.custom-dropdown.open');
    if (!openDd) return;

    if (e.key === 'Escape') {
      closeAllDropdowns();
      openDd.querySelector('.dropdown-trigger')?.focus();
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const options = [...openDd.querySelectorAll('.dropdown-option')];
      if (options.length === 0) return;
      const curIdx = options.findIndex(o => o.classList.contains('focused') || o.classList.contains('selected'));
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = (curIdx + delta + options.length) % options.length;
      options.forEach(o => o.classList.remove('focused'));
      options[nextIdx].classList.add('focused');
      options[nextIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const focused = openDd.querySelector('.dropdown-option.focused');
      if (focused) {
        e.preventDefault();
        focused.click();
      }
    }
  });

  setupDropdownToggle('task-folder-dropdown');
  setupDropdownToggle('task-type-dropdown');
  setupDropdownToggle('task-priority-dropdown');
  setupDropdownToggle('task-sort-dropdown');

  setupStaticOptionClicks('task-type-dropdown', 'task-type-select');
  setupStaticOptionClicks('task-priority-dropdown', 'task-priority-select');
  setupStaticOptionClicks('task-sort-dropdown', 'task-sort-select');
}

export function closeAllDropdowns() {
  document.querySelectorAll('.custom-dropdown').forEach(dd => {
    dd.classList.remove('open');
    dd.querySelectorAll('.dropdown-option.focused').forEach(o => o.classList.remove('focused'));
  });
}

function setupDropdownToggle(dropdownId) {
  const dd = document.getElementById(dropdownId);
  if (!dd) return;
  const trigger = dd.querySelector('.dropdown-trigger');
  if (!trigger) return;

  trigger.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const isOpen = dd.classList.contains('open');
    closeAllDropdowns();
    if (!isOpen) {
      dd.classList.add('open');
    }
  };
}

function setupStaticOptionClicks(dropdownId, hiddenInputId) {
  const dd = document.getElementById(dropdownId);
  const hiddenInput = document.getElementById(hiddenInputId);
  if (!dd || !hiddenInput) return;

  dd.querySelectorAll('.dropdown-option').forEach(opt => {
    opt.onclick = (e) => {
      e.stopPropagation();
      const val = opt.dataset.value;
      hiddenInput.value = val;

      dd.querySelectorAll('.dropdown-option').forEach(o => {
        o.classList.toggle('selected', o.dataset.value === val);
        o.classList.remove('focused');
      });

      const label = dd.querySelector('.dropdown-label');
      const optText = opt.querySelector('.opt-text');
      if (label && optText) {
        label.textContent = optText.textContent;
      }
      const optIcon = opt.querySelector('.opt-icon');
      const triggerIcon = dd.querySelector('.dropdown-icon');
      if (triggerIcon && optIcon) {
        triggerIcon.innerHTML = optIcon.innerHTML;
      }

      dd.classList.remove('open');
      hiddenInput.dispatchEvent(new Event('change'));
    };
  });
}

export function setDropdownValue(dropdownId, hiddenInputId, value) {
  const dd = document.getElementById(dropdownId);
  const hiddenInput = document.getElementById(hiddenInputId);
  if (!dd || !hiddenInput) return;
  const opt = dd.querySelector(`.dropdown-option[data-value="${value}"]`);
  if (!opt) return;
  hiddenInput.value = value;
  dd.querySelectorAll('.dropdown-option').forEach(o => o.classList.toggle('selected', o === opt));
  const label = dd.querySelector('.dropdown-label');
  const optText = opt.querySelector('.opt-text');
  if (label && optText) label.textContent = optText.textContent;
}

export function syncFolderDropdownToView(folderId) {
  const hiddenInput = document.getElementById('task-folder-select');
  if (hiddenInput && folderId) {
    hiddenInput.value = String(folderId);
  }
  updateFolderDropdown();
}

export function updateFolderDropdown() {
  const dd = document.getElementById('task-folder-dropdown');
  const hiddenInput = document.getElementById('task-folder-select');
  if (!dd || !hiddenInput) return;

  const menu = dd.querySelector('.dropdown-menu');
  if (!menu) return;

  menu.innerHTML = '';

  const tree = getFlattenedFolderTree();
  let selectedId = parseInt(hiddenInput.value, 10);

  if (isNaN(selectedId) || !state.folders.some(f => f.id === selectedId)) {
    if (typeof state.currentView === 'number' && state.folders.some(f => f.id === state.currentView)) {
      selectedId = state.currentView;
    } else {
      selectedId = tree.length > 0 ? tree[0].folder.id : null;
    }
  }

  if (selectedId !== null) {
    hiddenInput.value = String(selectedId);
  }

  let selectedFolder = null;

  tree.forEach(({ folder, depth }) => {
    const isSelected = folder.id === selectedId;
    if (isSelected) selectedFolder = folder;

    const item = document.createElement('div');
    item.className = `dropdown-option ${isSelected ? 'selected' : ''}`;
    item.dataset.value = folder.id;
    if (depth > 0) {
      item.style.paddingLeft = `${12 + depth * 14}px`;
    }

    const prefix = depth > 0 ? '<span class="opt-tree-branch">└</span>' : '';
    const weeklyBadge = folder.auto_reset_weekly
      ? `<span class="opt-badge" title="Hebdo">${renderIcon('repeat')}</span>`
      : '';

    item.innerHTML = `
      ${prefix}
      <span class="opt-icon">${renderIcon(folder.icon)}</span>
      <span class="opt-text">${escapeHtml(folder.name)}</span>
      ${weeklyBadge}
      <span class="opt-check">${renderIcon('check')}</span>
    `;

    item.onclick = (e) => {
      e.stopPropagation();
      hiddenInput.value = String(folder.id);
      updateFolderDropdown();
      dd.classList.remove('open');
      hiddenInput.dispatchEvent(new Event('change'));
    };

    menu.appendChild(item);
  });

  const label = dd.querySelector('.dropdown-label');
  const triggerIcon = dd.querySelector('.dropdown-icon');

  if (selectedFolder) {
    if (label) label.textContent = selectedFolder.name;
    if (triggerIcon) triggerIcon.innerHTML = renderIcon(selectedFolder.icon);
  } else if (tree.length > 0) {
    if (label) label.textContent = tree[0].folder.name;
    if (triggerIcon) triggerIcon.innerHTML = renderIcon(tree[0].folder.icon);
  } else {
    if (label) label.textContent = "Aucun dossier";
    if (triggerIcon) triggerIcon.innerHTML = renderIcon('folder');
  }
}
