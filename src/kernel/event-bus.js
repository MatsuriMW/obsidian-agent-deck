// Zero-dependency typed event bus for micro-kernel bounded contexts (L0 leaf).

export const KERNEL_EVENTS = Object.freeze({
  SCAN_STARTED: "scan:started",
  SCAN_COMPLETED: "scan:completed",
  SETTINGS_CHANGED: "settings:changed",
  LOCAL_TRACKING_CHANGED: "tracking:local-changed",
  DELEGATION_UPDATED: "delegation:updated",
  UI_REFRESH: "ui:refresh",
  NOTE_UPDATED: "note:updated",
  MEMORY_UPDATED: "memory:updated",
});

/** Lightweight publish-subscribe event bus with per-listener error isolation. */
export class TypedEventBus {
  constructor() {
    this._listeners = new Map();
  }

  on(event, handler) {
    if (typeof event !== "string" || typeof handler !== "function") {
      return () => {};
    }
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this._listeners.delete(event);
    };
  }

  once(event, handler) {
    if (typeof handler !== "function") return () => {};
    const off = this.on(event, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set || set.size === 0) return 0;
    let delivered = 0;
    for (const handler of [...set]) {
      try {
        handler(payload);
        delivered++;
      } catch (err) {
        console.error(`[agent-deck] event-bus listener error on "${event}"`, err);
      }
    }
    return delivered;
  }

  listenerCount(event) {
    return this._listeners.get(event)?.size || 0;
  }

  clear() {
    this._listeners.clear();
  }
}
