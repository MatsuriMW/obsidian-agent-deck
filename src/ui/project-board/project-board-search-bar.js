// Project Task Board live search input bar (.ad-ptb-search):
// IME composition protection, 120ms debounce via ManagedTimers, `/` focus, Esc clear, Enter/Shift+Enter hit stepping.

import { t } from "../../i18n.js";
import { setLucide } from "../icons.js";

const SEARCH_DEBOUNCE_MS = 120;

/**
 * Mount the compact Project Task Board search bar inside the filter strip.
 */
export function createBoardSearchBar(parent, {
  timers = null,
  initialValue = "",
  onQueryChange = null,
  onStepHit = null,
} = {}) {
  const root = parent.createDiv({ cls: "ad-search ad-ptb-search" });
  const iconEl = root.createSpan({ cls: "ad-search__icon", attr: { "aria-hidden": "true" } });
  setLucide(iconEl, "search");

  const label = t("搜索任务、对话、/btw、记忆…");
  const input = root.createEl("input", {
    cls: "ad-search__input ad-ptb-search__input",
    attr: {
      type: "search",
      placeholder: label,
      title: t("搜索任务、对话、/btw、记忆（/ 聚焦，Enter 下一处，Esc 清空）"),
      "aria-label": label,
      value: initialValue,
    },
  });

  const clearBtn = root.createEl("button", {
    cls: "ad-ptb-search__clear",
    text: "×",
    attr: { type: "button", title: t("清空搜索"), "aria-label": t("清空搜索") },
  });
  clearBtn.hidden = !String(initialValue || "");

  let composing = false;
  let timerId = null;

  const syncClear = (val) => {
    clearBtn.hidden = !String(val || "");
  };

  const commitNow = (val) => {
    if (timerId != null) {
      timers?.clear?.(timerId);
      timerId = null;
    }
    const next = String(val ?? "");
    syncClear(next);
    onQueryChange?.(next);
  };

  const scheduleCommit = (val) => {
    const next = String(val ?? "");
    syncClear(next);
    if (timerId != null) timers?.clear?.(timerId);
    if (timers && typeof timers.setTimeout === "function") {
      timerId = timers.setTimeout(() => {
        timerId = null;
        onQueryChange?.(input.value);
      }, SEARCH_DEBOUNCE_MS);
    } else {
      onQueryChange?.(next);
    }
  };

  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    commitNow(input.value);
  });
  input.addEventListener("input", (e) => {
    if (e?.isComposing || composing) return;
    scheduleCommit(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (!e || e.isComposing || composing) return;
    if (e.key === "Escape") {
      if (input.value) {
        e.preventDefault?.();
        e.stopPropagation?.();
        input.value = "";
        commitNow("");
      }
      return;
    }
    if (e.key === "Enter" && input.value.trim()) {
      e.preventDefault?.();
      e.stopPropagation?.();
      if (timerId != null) commitNow(input.value);
      onStepHit?.(e.shiftKey ? -1 : 1);
    }
  });
  clearBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    input.value = "";
    commitNow("");
    input.focus?.();
  });

  return {
    root,
    input,
    clearBtn,
    focus() {
      input.focus?.();
      input.select?.();
    },
    sync(val) {
      const next = String(val ?? "");
      if (input.value !== next) input.value = next;
      syncClear(next);
    },
    dispose() {
      if (timerId != null) {
        timers?.clear?.(timerId);
        timerId = null;
      }
    },
  };
}
