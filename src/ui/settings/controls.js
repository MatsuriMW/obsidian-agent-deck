// Reusable settings card, collapsible section, and form control builders.
// Zero import back to src/settings.js.

import { Notice } from "obsidian";
import { EFFORTS } from "../../constants.js";
import { JOURNAL_PROVIDERS, fetchAgyModels } from "../../llm.js";
import { t } from "../../i18n.js";

function bindSummaryActionGuard(el) {
  el.addEventListener?.("click", (event) => {
    if (event?.target?.closest?.("button")) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
}

export function createSettingsCard(parent, title, sub, renderRight = null, opts = null, onToc = null) {
  const col = opts?.collapsible && typeof opts.collapsible === "object" ? opts.collapsible : null;
  if (col) {
    const d = parent.createEl("details", {
      cls: "ad-card ad-card--collapsible" + (opts?.cls ? " " + opts.cls : ""),
    });
    if (col.key && d.dataset) d.dataset.section = col.key;
    const subOpen = col.subOpen || opts?.subOpen || null;
    const isForced = Boolean(col.forceOpen);
    d.open = isForced ? true : (subOpen?.[col.key] ?? Boolean(col.defaultOpen));
    d.ontoggle = () => {
      if (!isForced && d.isConnected && subOpen && col.key) subOpen[col.key] = d.open;
    };
    if (onToc && title && opts?.toc !== false) {
      onToc(d, opts?.tocLabel || title);
    }
    if (title) {
      const h = d.createEl("summary", {
        cls: "ad-card__head ad-card__head--toggle" + (renderRight ? " ad-card__head--bar" : ""),
      });
      const textWrap = h.createDiv({ cls: "ad-card__head-text" });
      const titleEl = textWrap.createDiv({ cls: "ad-card__title" });
      titleEl.createSpan({ text: title });
      if (col.count !== undefined && col.count !== null) {
        titleEl.createSpan({ cls: "ad-subdetails__count", text: String(col.count) });
      }
      if (sub) textWrap.createDiv({ cls: "ad-card__sub", text: sub });
      if (renderRight) {
        const actionsEl = h.createDiv({ cls: "ad-card__head-actions" });
        bindSummaryActionGuard(actionsEl);
        renderRight(actionsEl, h, d);
      }
    }
    const body = d.createDiv({ cls: "ad-card__body" });
    body._details = d;
    return body;
  }
  const c = parent.createDiv({ cls: "ad-card" + (opts?.cls ? " " + opts.cls : "") });
  if (onToc && title && opts?.toc !== false) {
    onToc(c, opts?.tocLabel || title);
  }
  if (title) {
    const h = c.createDiv({ cls: "ad-card__head" + (renderRight ? " ad-card__head--bar" : "") });
    const textWrap = renderRight ? h.createDiv({ cls: "ad-card__head-text" }) : h;
    textWrap.createDiv({ cls: "ad-card__title", text: title });
    if (sub) textWrap.createDiv({ cls: "ad-card__sub", text: sub });
    if (renderRight) renderRight(h.createDiv({ cls: "ad-card__head-actions" }), h);
  }
  return c;
}

export function createSubDetails(parent, subOpen, key, title, defaultOpen = false, tocCallback = null, opts = null) {
  const d = parent.createEl("details", {
    cls: "ad-subdetails" + (opts?.cls ? " " + opts.cls : ""),
  });
  if (d.dataset) d.dataset.section = key;
  const isForced = Boolean(opts?.forceOpen);
  d.open = isForced ? true : (subOpen[key] ?? defaultOpen);
  d.ontoggle = () => {
    if (!isForced && d.isConnected) subOpen[key] = d.open;
  };
  if (tocCallback) tocCallback(d);
  const hasSub = Boolean(opts?.sub);
  const hasRight = typeof opts?.renderRight === "function";
  const hasCount = opts?.count !== undefined && opts?.count !== null;
  let sumCls = "ad-subdetails__head";
  if (hasRight) sumCls += " ad-subdetails__head--bar";
  if (hasSub) sumCls += " ad-subdetails__head--stack";
  const sum = d.createEl("summary", { cls: sumCls });
  let countEl = null;
  if (hasSub) {
    const titleWrap = sum.createDiv({ cls: "ad-subdetails__titlewrap" });
    const titleLine = titleWrap.createDiv({ cls: "ad-subdetails__titleline" });
    titleLine.createSpan({ cls: opts?.titleCls || "ad-subdetails__title", text: title });
    if (hasCount) {
      countEl = titleLine.createSpan({
        cls: "ad-subdetails__count" + (opts?.countCls ? " " + opts.countCls : ""),
        text: String(opts.count),
      });
    }
    titleWrap.createDiv({ cls: "ad-subdetails__sub", text: opts.sub });
  } else {
    sum.createSpan({ ...(opts?.titleCls ? { cls: opts.titleCls } : {}), text: title });
    if (hasCount) {
      countEl = sum.createSpan({
        cls: "ad-subdetails__count" + (opts?.countCls ? " " + opts.countCls : ""),
        text: String(opts.count),
      });
    }
  }
  if (hasRight) {
    const actionsEl = sum.createDiv({
      cls: "ad-subdetails__actions" + (opts?.actionsCls ? " " + opts.actionsCls : ""),
    });
    bindSummaryActionGuard(actionsEl);
    opts.renderRight(actionsEl, sum, d);
  }
  const body = d.createDiv({ cls: "ad-subdetails__body" });
  body._details = d;
  body._countEl = countEl;
  return body;
}

export function createSettingRow(parent, name, desc, right) {
  const r = parent.createDiv({ cls: "ad-row" });
  const left = r.createDiv({ cls: "ad-row__left" });
  left.createDiv({ cls: "ad-row__name", text: name });
  if (desc) left.createDiv({ cls: "ad-row__desc", text: desc });
  const rr = r.createDiv({ cls: "ad-row__right" });
  if (typeof right === "function") right(rr, r);
  else if (typeof right === "string") rr.createSpan({ cls: "ad-row__value", text: right });
  else if (right) rr.appendChild(right);
  if (Array.from(rr.children || []).some((c) => c.classList?.contains?.("ad-seg--many")) || rr.querySelector?.(".ad-seg--many")) {
    r.classList?.add?.("ad-row--stack");
  }
  return r;
}

export function createToggle(parent, value, onChange, disabled = false) {
  const b = parent.createEl("button", { cls: "ad-switch" + (value ? " is-on" : "") + (disabled ? " is-disabled" : ""), attr: { role: "switch", "aria-checked": String(!!value) } });
  b.createSpan({ cls: "ad-switch__knob" });
  let on = !!value;
  b.setOn = (v) => { on = !!v; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", String(on)); };
  if (!disabled) b.onclick = () => { b.setOn(!on); onChange(on); };
  return b;
}

export function createSegmented(parent, options, value, onChange, cls = "") {
  const box = parent.createDiv({ cls: "ad-seg " + (options.length > 2 ? "ad-seg--many " : "") + cls });
  for (const opt of options) {
    const b = box.createEl("button", { cls: "ad-seg__btn" + (opt.id === value ? " is-on" : ""), text: opt.label, attr: { "aria-pressed": String(opt.id === value) } });
    b.title = opt.hint || "";
    b.onclick = () => {
      for (const choice of box.children) {
        choice.classList.toggle("is-on", choice === b);
        choice.setAttribute("aria-pressed", String(choice === b));
      }
      onChange(opt.id);
    };
  }
  return box;
}

export function createSelectInput(parent, options, value, onChange, cls = "") {
  const sel = parent.createEl("select", { cls: "ad-select" + (cls ? " " + cls : "") });
  for (const opt of options) {
    const o = sel.createEl("option", { text: opt.label, attr: { value: opt.id } });
    if (opt.id === value) o.selected = true;
  }
  sel.onchange = () => onChange(sel.value);
  return sel;
}

export function createTextInput(parent, value, placeholder, onChange, cls = "") {
  const input = parent.createEl("input", { cls: "ad-input " + cls, attr: { value: value || "", placeholder: placeholder || "" } });
  input.onchange = () => onChange(input.value);
  return input;
}

export function createNumberInput(parent, value, min, max, onChange) {
  const input = parent.createEl("input", { cls: "ad-input ad-input--num", attr: { type: "number", value: String(value), min: String(min), max: String(max) } });
  input.onchange = () => { const n = Number(input.value); if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n))); };
  return input;
}

export function createBigButton(parent, label, onClick, cls = "") {
  const b = parent.createEl("button", { cls: "ad-btn " + cls, text: label });
  b.onclick = onClick;
  return b;
}

export function detectedProviderChoices(detected, firstOption) {
  return [
    firstOption,
    ...detected.providers.map((x) => ({
      id: x.id,
      label: `${x.label} ${x.available ? t("（已登录）") : x.found ? t("（未登录）") : t("（未安装）")}`,
    })),
    { id: "api", label: t("自定义 API（OpenAI 兼容）") },
  ];
}

export function renderProviderPresetRow(tab, parent, { label, desc, resolved, emptyLabel, value, onChange, showAgyRefresh = false, agyPath = "" }) {
  const spec = JOURNAL_PROVIDERS[resolved];
  const presetModels = [...new Set([
    ...(resolved === "agy" && tab._agyJournalModels?.length ? tab._agyJournalModels : []),
    ...(spec?.models || []),
  ])];
  if (resolved === "api" || !presetModels.length) return;
  tab.row(parent, label, desc, (rr) => {
    tab.selectInput(
      rr,
      [{ id: "", label: emptyLabel }, ...presetModels.map((m) => ({ id: m, label: m }))],
      presetModels.includes(value) ? value : "",
      onChange,
    );
    if (showAgyRefresh && resolved === "agy") {
      tab.bigButton(rr, t("刷新列表"), async () => {
        const list = await fetchAgyModels(agyPath);
        if (!list.length) return new Notice(t("没有读到可用 agy 模型"));
        tab._agyJournalModels = list;
        new Notice(t("已读取 {n} 个 agy 模型", { n: list.length }));
        tab.display();
      });
    }
  });
}

export function renderModelTestRow(tab, parent, { label, desc, value, placeholder, wide, onChange, pendingText, testFn }) {
  tab.row(parent, label, desc, (rr) => {
    tab.textInput(rr, value, placeholder, onChange, wide ? "ad-input--wide" : "");
    tab.bigButton(rr, t("测试连接"), async () => {
      new Notice(pendingText, 2500);
      try {
        const reply = await testFn();
        new Notice(t("整理模型可用：{reply}", { reply: reply.slice(0, 60) || "OK" }), 5000);
      } catch (e) {
        new Notice(t("整理模型不可用：{msg}", { msg: e?.message || String(e) }), 8000);
      }
    });
  });
}

export function renderApiCredentialsAndEffort(tab, parent, { showApi, showEffort, urlLabel, urlValue, onUrlChange, keyLabel, keyValue, onKeyChange, effortLabel, effortValue, onEffortChange }) {
  if (showApi) {
    tab.rowText(parent, urlLabel, t("填写服务商接口地址（自动补齐 /chat/completions）"), urlValue, "https://api.deepseek.com", onUrlChange, "ad-input--wide");
    const keyInput = tab.rowText(parent, keyLabel, t("支持 env:变量名 或 secret:键名（推荐，避免明文进同步盘）；直接填则存于 data.json"), keyValue, t("输入 API Key、env:VAR 或 secret:key（本地 Ollama 可留空）"), onKeyChange, "ad-input--wide");
    keyInput.type = "password";
  } else if (showEffort) {
    tab.rowSegmented(parent, effortLabel, "", EFFORTS.codex, effortValue, onEffortChange);
  }
}

export function renderClientWikiHint(parent, onOpen = null) {
  const url = encodeURI(t("https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models#三全部-22-家内置-agent--自定义-acp-能力矩阵"));
  const hint = parent.createDiv({ cls: "ad-hint ad-client-wiki-hint" });
  hint.createSpan({ text: t("部分客户端（主要是一些国内客户端）不支持委派，部分客户端有一些前置的安装或开关配置需求，具体可查看 ") });
  const link = hint.createEl("a", {
    cls: "external-link",
    text: t("GitHub Wiki（支持列表与前置要求）"),
    href: url,
    attr: { href: url, target: "_blank", rel: "noopener noreferrer" },
  });
  if (typeof onOpen === "function") {
    link.onclick = (event) => {
      event?.preventDefault?.();
      onOpen(url);
    };
  }
}
