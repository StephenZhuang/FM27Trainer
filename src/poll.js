import { api } from "./api.js";

const LIGHT_MS = 7000;
const LIGHT_COLLAPSED_MS = 30000;
const MID_MS = 60000;
const HEAVY_TTL_MS = 10 * 60 * 1000;

export class Poller {
  constructor() {
    this.lightTimer = 0;
    this.midTimer = 0;
    this.collapsed = false;
    this.stopped = false;
    this.lightBusy = false;
    this.midBusy = false;
    this.midPending = false;
    this.heavy = null;
    this.loads = null;
    this.gameDate = null;
    this.listeners = new Set();
    this.state = { status: "waiting", message: "", squad: null, mid: null };
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit() {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch (error) {
        console.error(error);
      }
    }
  }

  start() {
    this.stopped = false;
    this.scheduleLight();
    this.scheduleMid();
    void this.refreshLight();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.lightTimer);
    clearTimeout(this.midTimer);
  }

  setCollapsed(collapsed) {
    if (this.collapsed === collapsed) return;
    this.collapsed = collapsed;
    this.scheduleLight();
  }

  scheduleLight(delay) {
    clearTimeout(this.lightTimer);
    if (this.stopped) return;
    this.lightTimer = setTimeout(async () => {
      try {
        await this.refreshLight();
      } finally {
        if (!this.stopped) this.scheduleLight();
      }
    }, delay ?? (this.collapsed ? LIGHT_COLLAPSED_MS : LIGHT_MS));
  }

  scheduleMid() {
    clearTimeout(this.midTimer);
    if (this.stopped) return;
    this.midTimer = setTimeout(async () => {
      try {
        await this.refreshMid();
      } finally {
        if (!this.stopped) this.scheduleMid();
      }
    }, MID_MS);
  }

  async refreshLight() {
    if (this.lightBusy) return;
    this.lightBusy = true;
    try {
      const result = await api.squad();
      if (!result.ok) {
        this.state = { ...this.state, status: result.kind, message: result.message, squad: null };
        this.emit();
        return;
      }
      const data = result.data;
      const saveChanged =
        (this.loads !== null && data.loads !== null && data.loads !== this.loads) ||
        (this.gameDate !== null && data.gameDate !== null && data.gameDate !== this.gameDate);
      this.loads = data.loads ?? this.loads;
      this.gameDate = data.gameDate ?? this.gameDate;
      this.state = { ...this.state, status: "ready", message: "", squad: data };
      this.emit();
      if (saveChanged) {
        this.heavy = null;
        void this.refreshMid();
      }
    } finally {
      this.lightBusy = false;
    }
  }

  async refreshMid() {
    if (this.midBusy) {
      this.midPending = true;
      return;
    }
    this.midBusy = true;
    try {
      const [tactics, finances, fixtures, details] = await Promise.allSettled([
        api.tactics(),
        api.finances(),
        api.fixtures(),
        api.details(),
      ]);
      this.state = { ...this.state, mid: { tactics, finances, fixtures, details } };
      this.emit();
    } finally {
      this.midBusy = false;
      if (this.midPending) {
        this.midPending = false;
        void this.refreshMid();
      }
    }
  }

  async search(filter = {}, order = {}, limit) {
    const key = JSON.stringify([filter, order, limit]);
    if (
      this.heavy &&
      Date.now() - this.heavy.at < HEAVY_TTL_MS &&
      this.heavy.gameDate === this.gameDate &&
      this.heavy.key === key
    ) {
      return { ok: true, data: this.heavy.data };
    }
    const result = await api.search(filter, order, limit);
    if (result.ok) {
      this.heavy = { at: Date.now(), gameDate: this.gameDate, key, data: result.data };
    }
    return result;
  }
}
