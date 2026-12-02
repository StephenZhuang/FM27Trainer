const STORE_KEY = "fm27.shell";
const COLLAPSED_HEIGHT = 64;
const DEFAULT = { x: null, y: null, height: 720, alwaysOnTop: true };

export class Shell {
  constructor() {
    this.win = window.__TAURI__?.window?.getCurrentWindow() ?? null;
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") ?? {};
    } catch {
      saved = {};
    }
    this.stored = { ...DEFAULT, ...saved };
    if (!Number.isFinite(this.stored.height) || this.stored.height < 200) {
      this.stored.height = DEFAULT.height;
    }
    this.collapsed = false;
    this.busy = false;
    this.expandedHeight = this.stored.height;
    this.saveTimer = 0;
    this.onCollapse = null;
  }

  async init({ onCollapse }) {
    if (!this.win) return this.stored.alwaysOnTop;
    this.onCollapse = onCollapse;
    const scale = await this.win.scaleFactor();
    const size = await this.win.innerSize();
    await this.win.setSize(
      new window.__TAURI__.dpi.LogicalSize(size.width / scale, this.stored.height),
    );
    if (this.stored.x !== null && this.stored.y !== null) {
      await this.win.setPosition(
        new window.__TAURI__.dpi.LogicalPosition(this.stored.x, this.stored.y),
      );
    }
    await this.win.setAlwaysOnTop(this.stored.alwaysOnTop);
    await this.win.onMoved(() => this.persistSoon());
    await this.win.onResized(() => this.persistSoon());
    return this.stored.alwaysOnTop;
  }

  async toggleCollapsed() {
    if (!this.win) return this.collapsed;
    if (this.busy) return this.collapsed;
    this.busy = true;
    try {
      const scale = await this.win.scaleFactor();
      const size = await this.win.innerSize();
      const width = size.width / scale;
      if (!this.collapsed) {
        this.expandedHeight = size.height / scale;
        await this.win.setSize(new window.__TAURI__.dpi.LogicalSize(width, COLLAPSED_HEIGHT));
        this.collapsed = true;
      } else {
        await this.win.setSize(new window.__TAURI__.dpi.LogicalSize(width, this.expandedHeight));
        this.collapsed = false;
      }
      document.body.classList.toggle("collapsed", this.collapsed);
      this.persistSoon();
      this.onCollapse?.(this.collapsed);
      return this.collapsed;
    } finally {
      this.busy = false;
    }
  }

  async toggleAlwaysOnTop() {
    if (!this.win) return this.stored.alwaysOnTop;
    this.stored.alwaysOnTop = !this.stored.alwaysOnTop;
    await this.win.setAlwaysOnTop(this.stored.alwaysOnTop);
    this.persistSoon();
    return this.stored.alwaysOnTop;
  }

  close() {
    void this.win?.close();
  }

  persistSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.persist(), 600);
  }

  async persist() {
    try {
      const scale = await this.win.scaleFactor();
      const position = await this.win.outerPosition();
      const size = await this.win.innerSize();
      this.stored = {
        x: position.x / scale,
        y: position.y / scale,
        height: this.collapsed ? this.expandedHeight : size.height / scale,
        alwaysOnTop: this.stored.alwaysOnTop,
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(this.stored));
    } catch {
      // 窗口关闭过程中读取失败可忽略，下次移动/缩放会重试。
    }
  }
}
