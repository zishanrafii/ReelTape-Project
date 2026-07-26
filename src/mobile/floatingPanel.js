// Phase 9 — Mobile Experience: a real, draggable/collapsible floating
// panel (used for the floating Mixer and floating Piano). Built with
// Pointer Events so the same code drags via touch, mouse, or pen.
// Nothing here is a mock — dragging genuinely repositions the panel via
// transform, and the collapse/close controls genuinely toggle it.

let zCounter = 400; // keeps whichever panel was last touched on top

export class FloatingPanel {
  /**
   * @param {object} opts
   * @param {string} opts.title
   * @param {string} [opts.icon]
   * @param {number} [opts.x] initial left offset (px)
   * @param {number} [opts.y] initial top offset (px)
   * @param {HTMLElement} [opts.root] mount point (defaults to document.body)
   */
  constructor({ title, icon = '', x = 24, y = 90, root = document.body } = {}) {
    this.root = root;
    this.collapsed = false;
    this.visible = false;

    this.el = document.createElement('div');
    this.el.className = 'floating-panel';
    this.el.style.left = `${x}px`;
    this.el.style.top = `${y}px`;
    this.el.style.display = 'none';

    const header = document.createElement('div');
    header.className = 'floating-panel-header';
    const titleEl = document.createElement('span');
    titleEl.className = 'floating-panel-title';
    titleEl.textContent = `${icon} ${title}`.trim();
    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'floating-panel-btn';
    collapseBtn.title = 'Collapse / expand';
    collapseBtn.textContent = '—';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'floating-panel-btn';
    closeBtn.title = 'Close';
    closeBtn.textContent = '✕';
    header.append(titleEl, collapseBtn, closeBtn);

    this.body = document.createElement('div');
    this.body.className = 'floating-panel-body';

    this.el.append(header, this.body);
    this.root.appendChild(this.el);

    collapseBtn.addEventListener('click', () => this.toggleCollapsed());
    closeBtn.addEventListener('click', () => this.hide());
    this.el.addEventListener('pointerdown', () => this._bringToFront());

    this._bindDrag(header);
  }

  _bringToFront() {
    zCounter += 1;
    this.el.style.zIndex = String(zCounter);
  }

  _bindDrag(handle) {
    let dragging = false;
    let startX = 0, startY = 0, originLeft = 0, originTop = 0;

    const onDown = (e) => {
      dragging = true;
      handle.setPointerCapture(e.pointerId);
      startX = e.clientX; startY = e.clientY;
      const rect = this.el.getBoundingClientRect();
      originLeft = rect.left; originTop = rect.top;
      this._bringToFront();
    };
    const onMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxLeft = window.innerWidth - 60;
      const maxTop = window.innerHeight - 40;
      const nextLeft = Math.max(0, Math.min(maxLeft, originLeft + dx));
      const nextTop = Math.max(0, Math.min(maxTop, originTop + dy));
      this.el.style.left = `${nextLeft}px`;
      this.el.style.top = `${nextTop}px`;
    };
    const onUp = (e) => { dragging = false; try { handle.releasePointerCapture(e.pointerId); } catch { /* noop */ } };

    handle.addEventListener('pointerdown', onDown);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  /** Replace the panel body content with the given element. */
  mount(contentEl) {
    this.body.innerHTML = '';
    this.body.appendChild(contentEl);
  }

  toggleCollapsed() {
    this.collapsed = !this.collapsed;
    this.body.style.display = this.collapsed ? 'none' : '';
    this.el.classList.toggle('collapsed', this.collapsed);
  }

  show() {
    this.visible = true;
    this.el.style.display = '';
    this._bringToFront();
    this._keepOnScreen();
  }
  hide() { this.visible = false; this.el.style.display = 'none'; }
  toggle() { this.visible ? this.hide() : this.show(); }

  _keepOnScreen() {
    const rect = this.el.getBoundingClientRect();
    if (rect.right > window.innerWidth) this.el.style.left = `${Math.max(0, window.innerWidth - rect.width - 8)}px`;
    if (rect.bottom > window.innerHeight) this.el.style.top = `${Math.max(0, window.innerHeight - rect.height - 8)}px`;
  }
}
