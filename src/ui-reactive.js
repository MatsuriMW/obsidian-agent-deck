// Zero-dependency reactive selector and keyed DOM reconciliation primitives.

const keyedContainers = new WeakMap();

function keysEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Memoizes derived computation using an explicit cache-key callback.
 */
export function createMemoSelector(computeFn, keyFn) {
  let hasValue = false;
  let lastKey;
  let lastValue;
  const select = (...args) => {
    const nextKey = keyFn ? keyFn(...args) : (args.length <= 1 ? args[0] : args);
    if (hasValue && keysEqual(lastKey, nextKey)) return lastValue;
    lastValue = computeFn(...args);
    lastKey = Array.isArray(nextKey) ? nextKey.slice() : nextKey;
    hasValue = true;
    return lastValue;
  };
  select.invalidate = () => {
    hasValue = false;
    lastKey = undefined;
    lastValue = undefined;
  };
  return select;
}

/**
 * Sets element text only when the value actually changes.
 */
export function patchText(el, text) {
  if (!el) return false;
  const next = String(text ?? "");
  if (el._adText === next) return false;
  el._adText = next;
  if (typeof el.setText === "function") el.setText(next);
  else el.textContent = next;
  return true;
}

/**
 * Toggles a CSS class only when membership differs from the target boolean.
 */
export function patchClass(el, cls, on) {
  if (!el || !cls) return false;
  const want = Boolean(on);
  if (typeof el.classList?.contains === "function" && el.classList.contains(cls) === want) return false;
  if (typeof el.toggleClass === "function") el.toggleClass(cls, want);
  else if (want) el.classList?.add?.(cls);
  else el.classList?.remove?.(cls);
  return true;
}

/**
 * Sets or removes an attribute only when its string value changes.
 */
export function patchAttr(el, name, val) {
  if (!el || !name) return false;
  const next = val === null || val === undefined || val === false ? null : String(val);
  const cache = (el._adAttrs ||= new Map());
  if (!cache.has(name) && typeof el.getAttribute === "function") {
    const cur = el.getAttribute(name);
    if (cur === next) {
      cache.set(name, next);
      return false;
    }
  } else if (cache.has(name) && cache.get(name) === next) {
    return false;
  }
  cache.set(name, next);
  if (next === null) el.removeAttribute?.(name);
  else if (typeof el.setAttr === "function") el.setAttr(name, next);
  else el.setAttribute?.(name, next);
  return true;
}

/**
 * Sets a CSS custom property only when its value changes.
 */
export function patchStyleVar(el, prop, val) {
  if (!el?.style?.setProperty || !prop) return false;
  const next = val == null ? "" : String(val);
  const cache = (el._adStyle ||= new Map());
  if (cache.get(prop) === next) return false;
  cache.set(prop, next);
  el.style.setProperty(prop, next);
  return true;
}

/**
 * Reconciles keyed children in place when real DOM mutation methods exist,
 * falling back to clear+create on minimal unit-test DOM mocks.
 */
export function reconcileKeyed(container, items, { keyOf, create, update, onRemove } = {}) {
  if (!container) return [];
  const list = Array.isArray(items) ? items : [];
  const canMutate = typeof container.insertBefore === "function" && typeof container.removeChild === "function";
  if (!canMutate) {
    keyedContainers.delete(container);
    container.empty?.();
    return list.map((item, idx) => create(item, idx)).filter(Boolean);
  }

  let prevMap = keyedContainers.get(container);
  if (!prevMap) {
    prevMap = new Map();
    keyedContainers.set(container, prevMap);
  }

  const nextMap = new Map();
  const nextNodes = [];
  const nextNodeSet = new Set();

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const key = String(keyOf(item, i));
    let node = prevMap.get(key);
    if (node) {
      update?.(node, item, i);
    } else {
      node = create(item, i);
    }
    if (!node) continue;
    nextMap.set(key, node);
    nextNodes.push(node);
    nextNodeSet.add(node);
  }

  for (const [oldKey, oldNode] of prevMap.entries()) {
    if (nextMap.has(oldKey)) continue;
    onRemove?.(oldNode, oldKey);
    if (oldNode.parentNode === container) container.removeChild(oldNode);
    else oldNode.remove?.();
  }

  const rawChildren = [...(container.childNodes || container.children || [])];
  for (const child of rawChildren) {
    if (!nextNodeSet.has(child)) {
      if (child.parentNode === container) container.removeChild(child);
      else child.remove?.();
    }
  }

  let cursor = container.firstChild || null;
  for (let i = 0; i < nextNodes.length; i++) {
    const node = nextNodes[i];
    if (node === cursor) {
      cursor = cursor.nextSibling || null;
      continue;
    }
    container.insertBefore(node, cursor);
  }

  keyedContainers.set(container, nextMap);
  return nextNodes;
}
