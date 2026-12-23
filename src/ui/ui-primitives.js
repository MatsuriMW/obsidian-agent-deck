// Shared Obsidian modal & control primitives reused across dialogs and pickers.
import { ManagedTimers } from "../core/runtime-guard.js";

export function renderModalHead(parent, { title = "", subtitle = "", cls = "ad-modalhead" } = {}) {
  const head = parent.createDiv({ cls });
  if (title) head.createDiv({ cls: `${cls}__title`, text: title });
  if (subtitle) head.createDiv({ cls: `${cls}__sub`, text: subtitle });
  return head;
}

export function focusLater(el) {
  if (typeof el?.focus !== "function") return;
  const defer = typeof globalThis.requestAnimationFrame === "function"
    ? globalThis.requestAnimationFrame
    : queueMicrotask;
  defer(() => {
    try { el.focus(); } catch { /* detached */ }
  });
}

/**
 * Determine whether point `(px, py)` lies inside or on the boundary of triangle `ABC`.
 */
export function isPointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const cross = (x1, y1, x2, y2, x3, y3) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
  const d1 = cross(px, py, ax, ay, bx, by);
  const d2 = cross(px, py, bx, by, cx, cy);
  const d3 = cross(px, py, cx, cy, ax, ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Compute the safe-triangle polygon (CSS `polygon(...)`) protecting pointer travel
 * toward an open Obsidian DOM submenu while keeping straight-vertical item exits 0ms.
 */
export function computeSafeTrianglePolygon({
  cursor,
  itemRect,
  parentRect,
  subRect,
  pad = 6,
  mode = "corridor",
} = {}) {
  if (!cursor || !parentRect || !subRect) return null;
  if (!(subRect.width > 0 && subRect.height > 0)) return null;
  const subMidX = (subRect.left + subRect.right) / 2;
  const parentMidX = (parentRect.left + parentRect.right) / 2;
  const dir = subMidX >= parentMidX ? 1 : -1;
  const nearX = dir === 1 ? subRect.left : subRect.right;
  if ((cursor.x - nearX) * dir >= 0) return null;

  const overlapX = nearX + dir * 4;
  const topY = subRect.top - pad;
  const botY = subRect.bottom + pad;
  const clampAlongDir = (xVal, minTowardParent, maxTowardSub) => (
    dir === 1
      ? Math.min(maxTowardSub, Math.max(minTowardParent, xVal))
      : Math.max(maxTowardSub, Math.min(minTowardParent, xVal))
  );

  let points;
  if (mode === "corridor" && itemRect && itemRect.height > 0) {
    const edgeX = dir === 1 ? Math.min(itemRect.right, nearX) : Math.max(itemRect.left, nearX);
    points = [{ x: edgeX, y: itemRect.top }];
    if (topY < itemRect.top) {
      const denom = topY - cursor.y;
      const rawTop = denom !== 0 && cursor.y > itemRect.top
        ? cursor.x + (nearX - cursor.x) * ((itemRect.top - cursor.y) / denom)
        : cursor.x + dir;
      points.push({ x: clampAlongDir(rawTop, cursor.x, edgeX), y: itemRect.top });
    }
    points.push({ x: overlapX, y: topY }, { x: overlapX, y: botY });
    if (botY > itemRect.bottom) {
      const denom = botY - cursor.y;
      const rawBot = denom !== 0 && cursor.y < itemRect.bottom
        ? cursor.x + (nearX - cursor.x) * ((itemRect.bottom - cursor.y) / denom)
        : cursor.x + dir;
      points.push({ x: clampAlongDir(rawBot, cursor.x, edgeX), y: itemRect.bottom });
    }
    points.push({ x: edgeX, y: itemRect.bottom });
  } else {
    points = [
      { x: cursor.x - dir * 3, y: cursor.y },
      { x: overlapX, y: topY },
      { x: overlapX, y: botY },
    ];
  }

  const css = `polygon(${points.map((p) => `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`).join(", ")})`;
  return { dir, nearX, overlapX, topY, botY, points, css };
}

function makePointerEvent(doc, type, opts = {}) {
  const win = doc?.defaultView || globalThis;
  const Ctor = typeof win?.PointerEvent === "function" ? win.PointerEvent : win?.MouseEvent;
  if (typeof Ctor === "function") return new Ctor(type, { pointerType: "mouse", ...opts });
  return { type, pointerType: "mouse", ...opts };
}

function makeMouseEvent(doc, type, opts = {}) {
  const win = doc?.defaultView || globalThis;
  const Ctor = typeof win?.MouseEvent === "function" ? win.MouseEvent : null;
  return typeof Ctor === "function" ? new Ctor(type, opts) : { type, ...opts };
}

function rectHasArea(r) {
  return Boolean(r && r.width > 0 && r.height > 0);
}

/**
 * Attach Fitts/Safe-Triangle hover corridor protection to an Obsidian DOM `Menu`
 * and recursively to all nested `setSubmenu()` children. Safe no-op on native menus or minimal stubs.
 */
export function enableMenuSafeTriangle(menu, { dwellMs = 260, pad = 6 } = {}) {
  if (!menu || menu._adSafeTriangleAttached) return menu;
  if (!menu.dom || typeof menu.dom.addEventListener !== "function") return menu;
  menu._adSafeTriangleAttached = true;

  const doc = menu.dom.ownerDocument || globalThis.document;
  const win = doc?.defaultView || globalThis;
  const timers = new ManagedTimers(win);
  const submenus = [];
  const cleanups = [];
  let shield = null;
  let observer = null;
  let docKeyBound = false;
  let disposed = false;
  let seenConnected = Boolean(menu.dom.isConnected);
  let traveling = false;
  let dwellTimer = null;
  let bestProgressX = 0;
  let travelDir = 1;
  let lastCursor = null;
  let lastShieldPos = null;
  let pendingUpCleanup = null;

  const clearDwell = () => {
    if (dwellTimer) {
      timers.clear(dwellTimer);
      dwellTimer = null;
    }
  };

  const hideShield = () => {
    clearDwell();
    traveling = false;
    if (shield) shield.hidden = true;
  };

  const ensureShield = () => {
    if (shield || !doc?.createElement) return shield;
    shield = doc.createElement("div");
    shield.className = "ad-menu-safe-triangle";
    shield.hidden = true;
    shield.addEventListener("pointerenter", onShieldMove);
    shield.addEventListener("pointermove", onShieldMove);
    shield.addEventListener("pointerleave", onShieldLeave);
    shield.addEventListener("pointerdown", onShieldDown);
    return shield;
  };

  const findOpenSubmenu = () => {
    for (const entry of submenus) {
      const subDom = entry.subMenu?.dom;
      const itemDom = entry.item?.dom;
      if (!subDom || !itemDom) continue;
      if (subDom.isConnected === false) continue;
      const subRect = subDom.getBoundingClientRect?.();
      const itemRect = itemDom.getBoundingClientRect?.();
      if (rectHasArea(subRect) && rectHasArea(itemRect)) {
        return { entry, subDom, itemDom, subRect, itemRect };
      }
    }
    return null;
  };

  const mountShieldBefore = (subDom, poly) => {
    const el = ensureShield();
    const host = subDom?.parentNode;
    if (!el || !host || !poly) return;
    if (el.parentNode !== host || el.nextSibling !== subDom) {
      host.insertBefore(el, subDom);
    }
    if (el.style) el.style.clipPath = poly.css;
    el.hidden = false;
  };

  const dispatchHoverUnder = (x, y) => {
    hideShield();
    const under = doc?.elementFromPoint?.(x, y);
    const sib = under?.closest?.(".menu-item");
    if (sib && menu.dom.contains?.(sib)) {
      sib.dispatchEvent?.(makePointerEvent(doc, "pointerover", { bubbles: true, clientX: x, clientY: y }));
      sib.dispatchEvent?.(makeMouseEvent(doc, "mouseover", { bubbles: true, clientX: x, clientY: y }));
    }
  };

  const scheduleDwell = () => {
    clearDwell();
    dwellTimer = timers.setTimeout(() => {
      dwellTimer = null;
      if (disposed || !traveling || !lastShieldPos) return;
      dispatchHoverUnder(lastShieldPos.x, lastShieldPos.y);
    }, dwellMs);
  };

  const syncCorridor = (targetItem = null) => {
    if (disposed || traveling) return;
    const open = findOpenSubmenu();
    const parentRect = menu.dom.getBoundingClientRect?.();
    if (!open || !rectHasArea(parentRect) || !lastCursor) {
      hideShield();
      return;
    }
    if (targetItem && targetItem !== open.itemDom) {
      hideShield();
      return;
    }
    const poly = computeSafeTrianglePolygon({
      cursor: lastCursor,
      itemRect: open.itemRect,
      parentRect,
      subRect: open.subRect,
      pad,
      mode: "corridor",
    });
    if (!poly) hideShield();
    else mountShieldBefore(open.subDom, poly);
  };

  function onMenuPointer(e) {
    if (disposed || (e?.pointerType && e.pointerType !== "mouse")) return;
    lastCursor = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    if (menu.dom.isConnected) seenConnected = true;
    ensureLifecycleHooks();
    const hitItem = e.target?.closest?.(".menu-item") || null;
    syncCorridor(hitItem);
  }

  function onShieldMove(e) {
    if (disposed || (e?.pointerType && e.pointerType !== "mouse")) return;
    const open = findOpenSubmenu();
    const parentRect = menu.dom.getBoundingClientRect?.();
    if (!open || !rectHasArea(parentRect)) {
      hideShield();
      return;
    }
    const pos = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    const poly = computeSafeTrianglePolygon({
      cursor: pos,
      itemRect: open.itemRect,
      parentRect,
      subRect: open.subRect,
      pad,
      mode: "traveling",
    });
    if (!poly) {
      hideShield();
      return;
    }
    if (!traveling) {
      traveling = true;
      travelDir = poly.dir;
      bestProgressX = pos.x;
      lastShieldPos = pos;
      mountShieldBefore(open.subDom, poly);
      scheduleDwell();
      return;
    }
    if ((bestProgressX - pos.x) * travelDir > 6) {
      dispatchHoverUnder(pos.x, pos.y);
      return;
    }
    lastShieldPos = pos;
    if ((pos.x - bestProgressX) * travelDir >= 1) {
      bestProgressX = pos.x;
      mountShieldBefore(open.subDom, poly);
      scheduleDwell();
    }
  }

  function onShieldLeave(e) {
    if (disposed || (e?.pointerType && e.pointerType !== "mouse")) return;
    hideShield();
  }

  function onShieldDown(e) {
    if (disposed) return;
    e?.preventDefault?.();
    e?.stopPropagation?.();
    const x = e?.clientX ?? 0;
    const y = e?.clientY ?? 0;
    hideShield();
    const under = doc?.elementFromPoint?.(x, y);
    if (!under) return;
    const downItem = under.closest?.(".menu-item") || null;
    under.dispatchEvent?.(makePointerEvent(doc, "pointerover", { bubbles: true, clientX: x, clientY: y }));
    under.dispatchEvent?.(makeMouseEvent(doc, "mouseover", { bubbles: true, clientX: x, clientY: y }));
    under.dispatchEvent?.(makePointerEvent(doc, "pointerdown", { bubbles: true, clientX: x, clientY: y, button: e.button ?? 0 }));
    under.dispatchEvent?.(makeMouseEvent(doc, "mousedown", { bubbles: true, clientX: x, clientY: y, button: e.button ?? 0 }));
    if (downItem && menu.dom.contains?.(downItem) && doc?.addEventListener) {
      pendingUpCleanup?.();
      const onUp = (ue) => {
        pendingUpCleanup?.();
        const ux = ue?.clientX ?? x;
        const uy = ue?.clientY ?? y;
        const releaseUnder = doc?.elementFromPoint?.(ux, uy);
        if (releaseUnder?.closest?.(".menu-item") === downItem) {
          downItem.dispatchEvent?.(makeMouseEvent(doc, "click", { bubbles: true, clientX: ux, clientY: uy }));
        }
      };
      doc.addEventListener("pointerup", onUp, { once: true, capture: true });
      pendingUpCleanup = () => {
        doc.removeEventListener?.("pointerup", onUp, { capture: true });
        pendingUpCleanup = null;
      };
    }
  }

  const onDocKeyDown = () => hideShield();

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    hideShield();
    pendingUpCleanup?.();
    timers.dispose();
    observer?.disconnect?.();
    observer = null;
    shield?.remove?.();
    shield = null;
    menu.dom.removeEventListener?.("pointerover", onMenuPointer);
    menu.dom.removeEventListener?.("pointermove", onMenuPointer);
    if (docKeyBound) doc?.removeEventListener?.("keydown", onDocKeyDown, true);
    docKeyBound = false;
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* ignore */ }
    }
  };

  function ensureLifecycleHooks() {
    if (disposed) return;
    if (!docKeyBound && doc?.addEventListener) {
      doc.addEventListener("keydown", onDocKeyDown, { passive: true, capture: true });
      docKeyBound = true;
    }
    const host = menu.dom.parentNode;
    if (!observer && host && typeof win?.MutationObserver === "function") {
      observer = new win.MutationObserver(() => {
        if (disposed) return;
        if (menu.dom.isConnected) seenConnected = true;
        else if (seenConnected) { cleanup(); return; }
        if (!findOpenSubmenu()) hideShield();
      });
      observer.observe(host, { childList: true });
    }
  }

  menu.dom.addEventListener("pointerover", onMenuPointer);
  menu.dom.addEventListener("pointermove", onMenuPointer);
  menu.onHide?.(cleanup);

  if (typeof menu.addItem === "function") {
    const origAddItem = menu.addItem.bind(menu);
    menu.addItem = (cb) => origAddItem((item) => {
      if (item && typeof item.setSubmenu === "function" && !item._adSafeTriangleWrapped) {
        item._adSafeTriangleWrapped = true;
        const origSetSubmenu = item.setSubmenu.bind(item);
        item.setSubmenu = () => {
          const sub = origSetSubmenu();
          if (sub) {
            if (menu.useNativeMenu === false) sub.setUseNativeMenu?.(false);
            submenus.push({ item, subMenu: sub });
            enableMenuSafeTriangle(sub, { dwellMs, pad });
            if (sub.dom?.addEventListener) {
              const onSubEnter = (e) => {
                if (!e?.pointerType || e.pointerType === "mouse") hideShield();
              };
              sub.dom.addEventListener("pointerenter", onSubEnter);
              cleanups.push(() => sub.dom.removeEventListener?.("pointerenter", onSubEnter));
            }
          }
          return sub;
        };
      }
      cb?.(item);
    });
  }

  return menu;
}
