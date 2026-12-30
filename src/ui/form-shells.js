// Shared compound form-field shells (leading icon + input / select) with one unified focus-within ring.

import { setLucide } from "./icons.js";

/**
 * Create a compact search field shell (`<div class="ad-field-shell ad-search">`) with a Lucide icon and inner input.
 */
export function createSearchFieldShell(parent, {
  cls = "",
  inputCls = "",
  icon = "search",
  type = "search",
  placeholder = "",
  title = "",
  ariaLabel = "",
  value = "",
} = {}) {
  const root = parent.createDiv({ cls: `ad-field-shell ad-search${cls ? ` ${cls}` : ""}` });
  const iconEl = root.createSpan({ cls: "ad-field-shell__ico ad-search__icon", attr: { "aria-hidden": "true" } });
  setLucide(iconEl, icon);
  const attr = { type, value };
  if (placeholder) attr.placeholder = placeholder;
  if (title) attr.title = title;
  if (ariaLabel) attr["aria-label"] = ariaLabel;
  const input = root.createEl("input", {
    cls: `ad-field-shell__control ad-search__input${inputCls ? ` ${inputCls}` : ""}`,
    attr,
  });
  return { root, iconEl, input };
}

/**
 * Create a compound select field shell (`<label class="ad-field-shell ad-select-shell">`) with a Lucide icon and inner select.
 */
export function createSelectFieldShell(parent, {
  cls = "",
  selectCls = "",
  icon = "folder",
  ariaLabel = "",
  title = "",
} = {}) {
  const root = parent.createEl("label", { cls: `ad-field-shell ad-select-shell${cls ? ` ${cls}` : ""}` });
  const iconEl = root.createSpan({ cls: "ad-field-shell__ico ad-select-shell__ico", attr: { "aria-hidden": "true" } });
  setLucide(iconEl, icon);
  const attr = {};
  if (ariaLabel) attr["aria-label"] = ariaLabel;
  if (title) attr.title = title;
  const select = root.createEl("select", {
    cls: `ad-select ad-field-shell__control ad-select-shell__input${selectCls ? ` ${selectCls}` : ""}`,
    attr,
  });
  return { root, iconEl, select };
}
