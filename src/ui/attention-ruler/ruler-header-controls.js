// Shared Attention Ruler header controls (ui-shared):
// mode toggle (Status | Time), window presets (7d/30d/90d/all), layer toggles, undated pill, and search hit stepper.

import { TIME_AXIS_WINDOWS, normalizeTimeAxisLayers, normalizeTimeAxisWindow } from "../../core/attention-time-axis.js";
import { patchAttr, patchClass, patchText } from "../../core/ui-reactive.js";
import { t } from "../../i18n.js";

function getLayerDefs() {
  return [
    ["tasks", t("任务")],
    ["sessions", t("会话")],
    ["btw", "/btw"],
    ["memories", t("记忆")],
  ];
}

function getWindowLabel(preset) {
  return preset === "all" ? t("全部") : preset;
}

function ensureHeaderDom(host) {
  if (host._headEl) return host._headEl;
  const head = host.createDiv({ cls: "ad-ruler__bar-head" });
  const left = head.createDiv({ cls: "ad-ruler__head-left" });
  const right = head.createDiv({ cls: "ad-ruler__head-right" });

  // Mode segmented control: Status | Time
  const modeWrap = left.createDiv({
    cls: "ad-seg ad-seg--sm ad-ruler__mode",
    attr: { role: "group", "aria-label": t("刻度尺模式") },
  });
  const modeBtns = new Map();
  for (const id of ["status", "time"]) {
    const btn = modeWrap.createEl("button", {
      cls: "ad-seg__btn ad-ruler__mode-btn",
      attr: { type: "button", "data-ruler-mode": id },
    });
    btn.addEventListener?.("click", (e) => {
      e?.stopPropagation?.();
      host._callbacks?.onModeChange?.(id);
    });
    modeBtns.set(id, btn);
  }

  // Time window preset pills: 7d | 30d | 90d | All
  const winWrap = left.createDiv({
    cls: "ad-seg ad-seg--sm ad-ruler__windows",
    attr: { role: "group", "aria-label": t("时间窗范围") },
  });
  const winBtns = new Map();
  for (const preset of TIME_AXIS_WINDOWS) {
    const btn = winWrap.createEl("button", {
      cls: "ad-seg__btn ad-ruler__win-btn",
      attr: { type: "button", "data-ruler-window": preset },
    });
    btn.addEventListener?.("click", (e) => {
      e?.stopPropagation?.();
      host._callbacks?.onWindowChange?.(preset);
    });
    winBtns.set(preset, btn);
  }

  // Layer toggle chips
  const layersWrap = left.createDiv({
    cls: "ad-ruler__layers",
    attr: { role: "group", "aria-label": t("时间轴图层") },
  });
  const layerBtns = new Map();
  for (const [id] of [["tasks"], ["sessions"], ["btw"], ["memories"]]) {
    const btn = layersWrap.createEl("button", {
      cls: "ad-chip ad-ruler__layer",
      attr: { type: "button", "data-ruler-layer": id },
    });
    btn.addEventListener?.("click", (e) => {
      e?.stopPropagation?.();
      host._callbacks?.onToggleLayer?.(id);
    });
    layerBtns.set(id, btn);
  }

  // Undated items pill (honest separation instead of fake mtime)
  const undatedBtn = right.createEl("button", {
    cls: "ad-chip ad-ruler__undated",
    attr: { type: "button" },
  });
  undatedBtn.addEventListener?.("click", (e) => {
    e?.stopPropagation?.();
    host._callbacks?.onSelectUndated?.();
  });

  // Search hit stepper
  const hitsWrap = right.createDiv({ cls: "ad-ruler__hits" });
  const hitCountEl = hitsWrap.createSpan({ cls: "ad-ruler__hit-count" });
  const prevBtn = hitsWrap.createEl("button", {
    cls: "ad-ruler__hit-nav",
    text: "‹",
    attr: { type: "button" },
  });
  prevBtn.addEventListener?.("click", (e) => {
    e?.stopPropagation?.();
    host._callbacks?.onStepSearchHit?.(-1);
  });
  const nextBtn = hitsWrap.createEl("button", {
    cls: "ad-ruler__hit-nav",
    text: "›",
    attr: { type: "button" },
  });
  nextBtn.addEventListener?.("click", (e) => {
    e?.stopPropagation?.();
    host._callbacks?.onStepSearchHit?.(1);
  });

  head._modeWrap = modeWrap;
  head._modeBtns = modeBtns;
  head._winWrap = winWrap;
  head._winBtns = winBtns;
  head._layersWrap = layersWrap;
  head._layerBtns = layerBtns;
  head._undatedBtn = undatedBtn;
  head._hitsWrap = hitsWrap;
  head._hitCountEl = hitCountEl;
  head._prevBtn = prevBtn;
  head._nextBtn = nextBtn;
  host._headEl = head;
  return head;
}

/**
 * Hide the optional ruler header controls.
 */
export function hideRulerHeader(host) {
  if (host?._headEl) host._headEl.hidden = true;
}

/**
 * Render or hide the compact Attention Ruler control header.
 */
export function renderRulerHeader(host, state = {}) {
  const mode = state.mode === "time" ? "time" : "status";
  const showModeToggle = Boolean(state.modeToggle);
  const searchActive = Boolean(state.search?.active);
  const showHeader = showModeToggle || mode === "time" || searchActive;
  if (!showHeader) {
    hideRulerHeader(host);
    return;
  }

  const head = ensureHeaderDom(host);
  head.hidden = false;
  const isTime = mode === "time";

  // Mode toggle
  head._modeWrap.hidden = !showModeToggle;
  if (showModeToggle) {
    const statusBtn = head._modeBtns.get("status");
    const timeBtn = head._modeBtns.get("time");
    patchText(statusBtn, t("列序"));
    patchAttr(statusBtn, "title", t("按状态列序 1:1 映射当前视图任务"));
    patchAttr(statusBtn, "aria-pressed", !isTime ? "true" : "false");
    patchClass(statusBtn, "is-on", !isTime);

    patchText(timeBtn, t("时间轴"));
    patchAttr(timeBtn, "title", t("按真实发生时间等距铺开（含任务、会话、/btw 与记忆）"));
    patchAttr(timeBtn, "aria-pressed", isTime ? "true" : "false");
    patchClass(timeBtn, "is-on", isTime);
  }

  // Time window presets
  head._winWrap.hidden = !isTime;
  if (isTime) {
    const activeWin = normalizeTimeAxisWindow(state.windowPreset);
    for (const preset of TIME_AXIS_WINDOWS) {
      const btn = head._winBtns.get(preset);
      const on = preset === activeWin;
      patchText(btn, getWindowLabel(preset));
      patchAttr(btn, "aria-pressed", on ? "true" : "false");
      patchClass(btn, "is-on", on);
    }
  }

  // Layer toggles
  head._layersWrap.hidden = !isTime;
  if (isTime) {
    const layers = normalizeTimeAxisLayers(state.layers);
    for (const [id, label] of getLayerDefs()) {
      const btn = head._layerBtns.get(id);
      const on = Boolean(layers[id]);
      patchText(btn, label);
      patchAttr(btn, "aria-pressed", on ? "true" : "false");
      patchClass(btn, "is-on", on);
    }
  }

  // Undated count chip
  const undatedCount = isTime ? Math.max(0, Number(state.undatedCount) || 0) : 0;
  head._undatedBtn.hidden = undatedCount <= 0;
  if (undatedCount > 0) {
    patchText(head._undatedBtn, t("未标日期 ({n})", { n: undatedCount }));
    patchAttr(head._undatedBtn, "title", t("未标注日期的项目任务不虚构时间戳，点击切回列序查看"));
  }

  // Search hit stepper
  head._hitsWrap.hidden = !searchActive;
  if (searchActive) {
    const total = Math.max(0, Number(state.search?.hitTotal) || 0);
    const idx = Math.max(0, Number(state.search?.hitIndex) || 0);
    patchText(head._hitCountEl, total > 0 ? t("{cur} / {total} 命中", { cur: Math.min(idx + 1, total), total }) : t("0 命中"));
    head._prevBtn.disabled = total <= 1;
    head._nextBtn.disabled = total <= 1;
    patchAttr(head._prevBtn, "title", t("上一处命中 (Shift+Enter)"));
    patchAttr(head._prevBtn, "aria-label", t("上一处命中"));
    patchAttr(head._nextBtn, "title", t("下一处命中 (Enter)"));
    patchAttr(head._nextBtn, "aria-label", t("下一处命中"));
  }
}
