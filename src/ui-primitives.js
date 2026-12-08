// Shared Obsidian modal & control primitives reused across dialogs and pickers.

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
