// Shared Obsidian modal & control primitives reused across dialogs and pickers.

import { setLucide } from "./icons.js";

export function renderModalHead(parent, { title = "", subtitle = "", cls = "ad-modalhead" } = {}) {
  const head = parent.createDiv({ cls });
  if (title) head.createDiv({ cls: `${cls}__title`, text: title });
  if (subtitle) head.createDiv({ cls: `${cls}__sub`, text: subtitle });
  return head;
}

export function renderActionButton(parent, {
  cls = "ad-btn ad-btn--ghost",
  text = "",
  icon = "",
  type = "button",
  title = "",
  disabled = false,
  onClick = null,
} = {}) {
  const attr = { type };
  if (title) attr.title = title;
  const btn = parent.createEl("button", { cls, attr });
  if (icon) setLucide(btn.createSpan({ cls: "ad-btn__icon" }), icon);
  if (text) btn.createSpan({ text });
  if (disabled) btn.disabled = true;
  if (typeof onClick === "function") btn.onclick = onClick;
  return btn;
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
