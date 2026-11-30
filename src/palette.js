const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Ctrl+K / Cmd+K Quick-Jump Command Palette for instant fuzzy navigation
 * across services, host hubs, and quick actions (Overview, Fly Mode, Admin).
 */
export class QuickPalette {
  constructor(root, { onService, onGroup, onAction }) {
    this.root = root;
    this.onService = onService;
    this.onGroup = onGroup;
    this.onAction = onAction;
    this.items = [];
    this.filtered = [];
    this.selected = 0;
    this.openState = false;

    this.root.innerHTML = `
      <div class="pal-backdrop"></div>
      <div class="pal-modal">
        <div class="pal-search">
          <span class="pal-icon">⌘</span>
          <input type="text" id="pal-input" placeholder="Jump to service, host hub, IP, or action…" autocomplete="off" spellcheck="false">
          <kbd>ESC</kbd>
        </div>
        <div class="pal-list" id="pal-list"></div>
      </div>`;

    this.input = this.root.querySelector('#pal-input');
    this.list = this.root.querySelector('#pal-list');

    this.root.querySelector('.pal-backdrop').addEventListener('click', () => this.close());
    this.input.addEventListener('input', () => {
      this.selected = 0;
      this._render();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.selected = Math.min(this.filtered.length - 1, this.selected + 1);
        this._render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.selected = Math.max(0, this.selected - 1);
        this._render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this._pick(this.filtered[this.selected]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
  }

  get isOpen() {
    return this.openState;
  }

  setTopology(topology) {
    const groupsById = new Map((topology.groups || []).map((g) => [g.id, g]));
    this.items = [
      ...(topology.services || []).map((s) => ({
        kind: 'service',
        id: s.id,
        name: s.name,
        sub: `${s.ip || ''} · ${groupsById.get(s.group)?.name || s.group}`,
        iconUrl: s.iconUrl,
        badge: s.role || 'service',
        hay: `${s.name} ${s.ip} ${s.role || ''} ${groupsById.get(s.group)?.name || ''} ${s.description || ''}`.toLowerCase(),
      })),
      ...(topology.groups || []).map((g) => ({
        kind: 'group',
        id: g.id,
        name: g.name,
        sub: `${g.ip || ''} · ${g.hubLabel || g.kind}`,
        color: g.color,
        badge: 'hub',
        hay: `${g.name} ${g.ip} ${g.hubLabel || ''} hub zone`.toLowerCase(),
      })),
      { kind: 'action', id: 'overview', name: 'Return to Overview', sub: 'Reset camera (O)', badge: 'action', hay: 'overview reset home camera' },
      { kind: 'action', id: 'fly', name: 'Toggle Orbit / Free-Fly Mode', sub: 'Switch navigation (F)', badge: 'action', hay: 'fly orbit mode camera' },
      { kind: 'action', id: 'admin', name: 'Open Admin Topology Editor', sub: 'Edit nodes, hubs & LAN scanner (G)', badge: 'action', hay: 'admin editor scanner settings' },
    ];
    if (this.openState) this._render();
  }

  open() {
    this.openState = true;
    this.selected = 0;
    this.input.value = '';
    this.root.classList.add('is-open');
    this._render();
    requestAnimationFrame(() => this.input.focus());
  }

  close() {
    this.openState = false;
    this.root.classList.remove('is-open');
  }

  toggle() {
    if (this.openState) this.close();
    else this.open();
  }

  _pick(item) {
    if (!item) return;
    this.close();
    if (item.kind === 'service') this.onService?.(item.id);
    else if (item.kind === 'group') this.onGroup?.(item.id);
    else if (item.kind === 'action') this.onAction?.(item.id);
  }

  _render() {
    const q = this.input.value.trim().toLowerCase();
    this.filtered = q ? this.items.filter((it) => it.hay.includes(q)) : this.items.slice(0, 12);
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1);

    if (!this.filtered.length) {
      this.list.innerHTML = `<div class="pal-empty">No matching nodes, hubs, or actions.</div>`;
      return;
    }
    this.list.innerHTML = this.filtered
      .map(
        (it, i) => `
      <button type="button" class="pal-item ${i === this.selected ? 'is-selected' : ''}" data-idx="${i}">
        <span class="pal-item-icon">${
          it.iconUrl
            ? `<img src="${esc(it.iconUrl)}" alt="">`
            : it.color
              ? `<i class="pal-dot" style="background:${esc(it.color)}"></i>`
              : '⚡'
        }</span>
        <span class="pal-item-text"><b>${esc(it.name)}</b><small>${esc(it.sub)}</small></span>
        <span class="adm-tag">${esc(it.badge)}</span>
      </button>`
      )
      .join('');
    this.list.querySelectorAll('[data-idx]').forEach((b) =>
      b.addEventListener('click', () => this._pick(this.filtered[Number(b.dataset.idx)]))
    );
  }
}
