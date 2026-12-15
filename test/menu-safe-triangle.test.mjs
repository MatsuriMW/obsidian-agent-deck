import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeSafeTrianglePolygon,
  enableMenuSafeTriangle,
  isPointInTriangle,
} from "../src/ui/ui-primitives.js";

function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function rect(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

test("isPointInTriangle evaluates interior, edges, and exterior regardless of winding", () => {
  assert.equal(isPointInTriangle(5, 5, 0, 0, 10, 0, 5, 10), true);
  assert.equal(isPointInTriangle(5, 5, 5, 10, 10, 0, 0, 0), true);
  assert.equal(isPointInTriangle(5, 0, 0, 0, 10, 0, 5, 10), true);
  assert.equal(isPointInTriangle(0, 10, 0, 0, 10, 0, 5, 10), false);
});

test("computeSafeTrianglePolygon protects diagonal submenu travel while preserving straight-vertical exit", () => {
  const parentRect = rect(20, 20, 270, 340);
  const itemRect = rect(26, 70, 258, 30);
  const rightSub = rect(286, 68, 150, 302); // overlaps parent right edge by 4px

  const rightCorridor = computeSafeTrianglePolygon({
    cursor: { x: 100, y: 85 },
    itemRect,
    parentRect,
    subRect: rightSub,
    pad: 6,
    mode: "corridor",
  });
  assert.ok(rightCorridor);
  assert.equal(rightCorridor.dir, 1);
  assert.match(rightCorridor.css, /^polygon\(/);
  // Straight down directly below cursor (x=100, y=108) must NOT be trapped so vertical switching is 0ms.
  assert.equal(pointInPoly(100, 108, rightCorridor.points), false);
  // Diagonal down-right movement toward bottom of submenu (x=180, y=150) IS protected.
  assert.equal(pointInPoly(180, 150, rightCorridor.points), true);
  // Hovering inside parent item itself remains uncovered.
  assert.equal(pointInPoly(160, 85, rightCorridor.points), false);

  // Left-opening submenu near right edge of viewport
  const leftParent = rect(800, 20, 270, 340);
  const leftItem = rect(806, 70, 258, 30);
  const leftSub = rect(654, 68, 150, 302);
  const leftCorridor = computeSafeTrianglePolygon({
    cursor: { x: 960, y: 85 },
    itemRect: leftItem,
    parentRect: leftParent,
    subRect: leftSub,
    pad: 6,
    mode: "corridor",
  });
  assert.ok(leftCorridor);
  assert.equal(leftCorridor.dir, -1);
  assert.equal(pointInPoly(960, 108, leftCorridor.points), false);
  assert.equal(pointInPoly(850, 150, leftCorridor.points), true);

  // Past submenu edge returns null
  assert.equal(computeSafeTrianglePolygon({
    cursor: { x: 295, y: 85 },
    itemRect,
    parentRect,
    subRect: rightSub,
  }), null);
  assert.equal(computeSafeTrianglePolygon({
    cursor: { x: 790, y: 85 },
    itemRect: leftItem,
    parentRect: leftParent,
    subRect: leftSub,
  }), null);

  // Traveling triangle tightens as cursor moves closer to submenu
  const wide = computeSafeTrianglePolygon({ cursor: { x: 140, y: 140 }, itemRect, parentRect, subRect: rightSub, mode: "traveling" });
  const narrow = computeSafeTrianglePolygon({ cursor: { x: 240, y: 140 }, itemRect, parentRect, subRect: rightSub, mode: "traveling" });
  assert.ok(wide && narrow);
  assert.equal(wide.points.length, 3);
  assert.equal(pointInPoly(150, 160, narrow.points), false);
});

function createFakeMenuEnv() {
  const timers = new Map();
  let nextTimerId = 0;
  const win = {
    setTimeout(fn, ms) {
      const id = ++nextTimerId;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  function makeEl(cls = "", rectVal = rect(0, 0, 0, 0)) {
    const listeners = new Map();
    const children = [];
    const el = {
      className: cls,
      style: {},
      hidden: false,
      parentNode: null,
      _rect: rectVal,
      get children() { return children; },
      get isConnected() {
        let cur = el;
        while (cur) {
          if (cur === body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get nextSibling() {
        if (!el.parentNode) return null;
        const idx = el.parentNode.children.indexOf(el);
        return idx >= 0 ? el.parentNode.children[idx + 1] || null : null;
      },
      getBoundingClientRect() { return el._rect; },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c.contains(target));
      },
      closest(sel) {
        if (sel === ".menu-item") {
          let cur = el;
          while (cur) {
            if (cur.className.split(/\s+/).includes("menu-item")) return cur;
            cur = cur.parentNode;
          }
        }
        return null;
      },
      appendChild(child) {
        return el.insertBefore(child, null);
      },
      insertBefore(child, before) {
        if (child.parentNode) {
          const prevIdx = child.parentNode.children.indexOf(child);
          if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
        }
        const idx = before ? children.indexOf(before) : children.length;
        children.splice(idx >= 0 ? idx : children.length, 0, child);
        child.parentNode = el;
        return child;
      },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const event = { bubbles: true, cancelable: true, ...ev, target: ev?.target || el };
        const set = listeners.get(event.type);
        if (set) {
          for (const fn of [...set]) fn(event);
        }
        if (event.bubbles && el.parentNode && el.parentNode !== body) {
          el.parentNode.dispatchEvent(event);
        } else if (event.bubbles && el.parentNode === body) {
          body.dispatchEvent(event);
        }
        return true;
      },
      _listenerCount(type) { return listeners.get(type)?.size || 0; },
    };
    return el;
  }

  const body = makeEl("body", rect(0, 0, 1280, 800));
  let hitTarget = null;
  const doc = {
    body,
    defaultView: win,
    createElement() { return makeEl(); },
    elementFromPoint() { return hitTarget; },
    setHitTarget(el) { hitTarget = el; },
    addEventListener(type, fn) { body.addEventListener(`doc:${type}`, fn); },
    removeEventListener(type, fn) { body.removeEventListener(`doc:${type}`, fn); },
    dispatchKeyDown() { body.dispatchEvent({ type: "doc:keydown", key: "Escape", bubbles: false }); },
  };
  win.document = doc;
  const assignDoc = (el) => { el.ownerDocument = doc; return el; };

  class FakeMenu {
    constructor(menuRect = rect(20, 20, 270, 340)) {
      this.dom = assignDoc(makeEl("menu", menuRect));
      this.dom.ownerDocument = doc;
      this.useNativeMenu = false;
      this._hideCbs = [];
      this.items = [];
    }
    setUseNativeMenu(v) { this.useNativeMenu = v; return this; }
    onHide(cb) { this._hideCbs.push(cb); }
    addItem(fn) {
      const idx = this.items.length;
      const itemEl = assignDoc(makeEl("menu-item", rect(this.dom._rect.left + 6, this.dom._rect.top + 10 + idx * 32, this.dom._rect.width - 12, 30)));
      this.dom.appendChild(itemEl);
      const item = {
        dom: itemEl,
        setTitle() { return this; },
        setIcon() { return this; },
        setSubmenu() {
          const sub = new FakeMenu(rect(286, 68, 150, 302));
          sub.dom.ownerDocument = doc;
          item.submenu = sub;
          return sub;
        },
      };
      fn(item);
      this.items.push(item);
      return this;
    }
    open() { body.appendChild(this.dom); }
    hide() {
      this.dom.remove();
      for (const cb of this._hideCbs) cb();
    }
  }

  function fireNextTimer() {
    const first = timers.entries().next().value;
    if (!first) return false;
    const [id, entry] = first;
    timers.delete(id);
    entry.fn();
    return true;
  }

  return { doc, body, timers, fireNextTimer, makeEl, assignDoc, FakeMenu };
}

test("enableMenuSafeTriangle mounts shield before open submenu, supports L3 nesting, dwell expiry, regression, and cleanup", () => {
  const { body, timers, fireNextTimer, doc, FakeMenu } = createFakeMenuEnv();
  const menu = enableMenuSafeTriangle(new FakeMenu(rect(20, 20, 270, 340)), { dwellMs: 250 });

  let level2 = null;
  let level3 = null;
  let siblingEl = null;
  menu.addItem((it) => {
    level2 = it.setSubmenu();
    level2.addItem((sIt) => {
      level3 = sIt.setSubmenu();
      level3.addItem(() => {});
    });
  });
  menu.addItem((it) => {
    siblingEl = it.dom;
  });

  // Recursive attachment onto L2 and L3 submenus without breaking native/stub no-op safety
  assert.equal(level2._adSafeTriangleAttached, true);
  assert.equal(level3._adSafeTriangleAttached, true);
  assert.doesNotThrow(() => enableMenuSafeTriangle({ addItem() {} }));

  const siblingHovers = [];
  siblingEl.addEventListener("pointerover", (e) => siblingHovers.push(e));

  menu.open();
  body.appendChild(level2.dom);

  // Cursor enters first item -> corridor shield mounted directly before level2.dom
  menu.items[0].dom.dispatchEvent({ type: "pointerover", pointerType: "mouse", clientX: 100, clientY: 45 });
  const shield = body.children.find((el) => el.className === "ad-menu-safe-triangle");
  assert.ok(shield, "shield created");
  assert.equal(shield.hidden, false);
  assert.equal(shield.nextSibling, level2.dom, "shield placed right below submenu in stacking order");
  assert.match(shield.style.clipPath, /^polygon\(/);

  // Moving into shield diagonally starts traveling mode & schedules dwell timer without touching sibling
  shield.dispatchEvent({ type: "pointerenter", pointerType: "mouse", clientX: 140, clientY: 90 });
  assert.equal(timers.size, 1);
  assert.equal(siblingHovers.length, 0);

  // Advancing toward submenu shrinks triangle & resets timer
  const firstClip = shield.style.clipPath;
  const firstTimerId = [...timers.keys()][0];
  shield.dispatchEvent({ type: "pointermove", pointerType: "mouse", clientX: 200, clientY: 110 });
  assert.notEqual(shield.style.clipPath, firstClip);
  assert.equal(timers.has(firstTimerId), false);
  assert.equal(timers.size, 1);

  // Significant regression back toward parent hides shield immediately & hands hover to sibling under cursor
  doc.setHitTarget(siblingEl);
  shield.dispatchEvent({ type: "pointermove", pointerType: "mouse", clientX: 170, clientY: 115 });
  assert.equal(shield.hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(siblingHovers.length, 1);

  // Re-arm on item, enter shield, wait for dwell timer expiry -> hands hover to sibling under cursor
  menu.items[0].dom.dispatchEvent({ type: "pointerover", pointerType: "mouse", clientX: 100, clientY: 45 });
  assert.equal(shield.hidden, false);
  shield.dispatchEvent({ type: "pointerenter", pointerType: "mouse", clientX: 160, clientY: 105 });
  assert.equal(timers.size, 1);
  assert.equal(fireNextTimer(), true);
  assert.equal(shield.hidden, true);
  assert.equal(siblingHovers.length, 2);
  assert.equal(timers.size, 0);

  // Re-arm and verify entering submenu clears shield immediately
  menu.items[0].dom.dispatchEvent({ type: "pointerover", pointerType: "mouse", clientX: 100, clientY: 45 });
  assert.equal(shield.hidden, false);
  level2.dom.dispatchEvent({ type: "pointerenter", pointerType: "mouse", clientX: 290, clientY: 100 });
  assert.equal(shield.hidden, true);

  // Re-arm and verify Escape/keydown clears shield
  menu.items[0].dom.dispatchEvent({ type: "pointerover", pointerType: "mouse", clientX: 100, clientY: 45 });
  assert.equal(shield.hidden, false);
  doc.dispatchKeyDown();
  assert.equal(shield.hidden, true);

  // Enter shield to arm an active dwell timer, then hide menu -> active timer & shield are disposed cleanly
  menu.items[0].dom.dispatchEvent({ type: "pointerover", pointerType: "mouse", clientX: 100, clientY: 45 });
  shield.dispatchEvent({ type: "pointerenter", pointerType: "mouse", clientX: 160, clientY: 105 });
  assert.equal(timers.size, 1);
  level2.hide();
  menu.hide();
  assert.equal(body.children.includes(shield), false);
  assert.equal(timers.size, 0);
  assert.equal(menu.dom._listenerCount("pointerover"), 0);
});
