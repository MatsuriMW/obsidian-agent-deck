// Agent Deck — settings tab: Delegation, Agent Config, Models, Custom ACP & Routing.

import { Notice, Menu } from "obsidian";
import {
  AGENTS, EFFORTS, CLAUDE_PERMISSIONS, CODEX_SANDBOXES, DEFAULTS, syncDelegationSettings,
} from "../constants.js";
import { agentIcon } from "../icons.js";
import { t } from "../i18n.js";
import { syncModelGroups } from "../model-groups.js";
import { settingsAgentOrder } from "./agents.js";
import { delegateAgents, cliHandoffAgents, modelCatalogAgents, canDelegateDrop, hasAgentCapability } from "../agent-registry.js";
import { canRunInBackground } from "../agent-binaries.js";
import { canPickNativeFolder, folderExists, normalizeProjectFolder, pickNativeFolder, projectFolderEntries, sameFolder } from "../project-folders.js";
import { getTerminalOptions } from "../terminals.js";
import { AddModelModal, CustomAcpAgentModal } from "./modals.js";
import { resolveWipLimit } from "../staged-queue.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

function catalogSnapshot(src = {}) {
  return {
    enabled: [...(src.enabled || [])],
    pinned: [...(src.pinned || [])],
    order: [...(src.order || [])],
    custom: JSON.parse(JSON.stringify(src.custom || [])),
  };
}

export function strength(n, dots = false) {
  n = Math.max(0, Math.min(5, Number(n) || 0));
  if (dots) return "●".repeat(n) + "○".repeat(5 - n);
  return ["", "Very light", "Light", "Balanced", "Strong", "Deepest"][n] || "Balanced";
}

export function renderAcpCard(tab, body, cfg, spec, modelCtx) {
  const p = tab.plugin;
  const card = tab.agentCard(body, spec.id, spec.title, spec.sub, { forceOpen: modelCtx?.filterActive });
  tab.modelSelect(card, spec.id, p.defaultModel(spec.id), (v) => { tab.setDefaultModel(spec.id, v); tab.display(); });
  tab.effortControl(card, spec.id, cfg.effort || spec.defaultEffort || "medium", (v) => { tab.setDefaultEffort(spec.id, v); tab.display(); });
  tab.rowToggle(card, t("自动允许工具调用"), t("关闭后逐次确认工具权限"), cfg.autoApprove === true, (v) => { cfg.autoApprove = v; p.saveSettings(); card._refreshPills?.(); });
  const refreshModels = async () => {
    try {
      const models = await p.refreshAcpModels(spec.id);
      if (tab.draft) tab.draft = catalogSnapshot(p.settings.models);
      tab.subOpen[`models-${spec.id}`] = true;
      new Notice(spec.refreshNotice ? spec.refreshNotice(models.length) : t("已读取 {n} 个模型", { n: models.length }));
      tab.display();
    } catch (e) { new Notice(t("读取失败：{msg}", { msg: e.message }), 8000); }
  };
  tab.renderAgentModels(card, spec.id, modelCtx, { onRefresh: refreshModels, refreshTitle: spec.refreshLabel });
  const more = tab.subDetails(card, spec.moreKey, t("更多设置"));
  if (spec.openDesktopToggle) {
    tab.rowToggle(more, t("完成后自动在桌面版打开"), "", cfg.openDesktop === true, (v) => { cfg.openDesktop = v; p.saveSettings(); });
  }
  tab.rowText(more, spec.pathLabel || t("命令行路径"), spec.pathHint, cfg.path || "", spec.pathPlaceholder || spec.pathHint, (v) => { cfg.path = v.trim(); p.saveSettings(); }, "ad-input--wide");
  tab.rowText(more, t("工作目录"), spec.cwdHint || t("留空 = 库根目录"), cfg.cwd || "", t("留空 = 库根目录"), (v) => { cfg.cwd = v.trim(); p.saveSettings(); }, "ad-input--wide");
  if (spec.hasExtraArgs !== false) {
    tab.rowText(more, spec.extraArgsLabel || t("额外 ACP 参数"), t("可留空"), cfg.extraArgs || "", t("可留空"), (v) => { cfg.extraArgs = spec.trimExtraArgs === false ? v : v.trim(); p.saveSettings(); }, "ad-input--wide");
  }
  const btns = more.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(btns, spec.checkLabel, async () => new Notice(await p.checkBinary(spec.id), 6000));
  card.appendChild(more.parentElement);
  return card;
}

// 默认委派目标的可选状态与原因：只看能力表和本机 CLI，不按 Agent 名特判。
// 只能复制交接的 Agent 也能选（点把手 = 复制并唤起客户端），无人值守的派发另走 pickBackgroundDelegateTarget。
export function defaultTargetState(id, cfg = {}) {
  if (!canDelegateDrop(id)) return { selectable: false, reason: t("只追踪会话，没有委派入口") };
  if (canRunInBackground(id, cfg?.path || "")) return { selectable: true, reason: "" };
  return {
    selectable: true,
    reason: hasAgentCapability(id, "delegate")
      ? t("没检测到命令行，暂不能后台执行：点把手会复制任务并唤起客户端")
      : t("桌面版没有后台接口：点把手会复制任务并唤起客户端"),
  };
}

export function renderDelegateTab(tab, body) {
  const p = tab.plugin;
  const s = p.settings;
  const d = s.delegate;

  if (syncModelGroups(s, (id) => p.agentEnabled(id))) p.saveSettings();

  // 1. 委派 → 默认目标
  const targetAgents = settingsAgentOrder(s, "delegation", (id) => p.agentEnabled(id)).filter((id) => p.agentEnabled(id) && !AGENTS[id].trackingOnly);
  const destinations = tab.card(
    body,
    t("默认委派到"),
    t("仅显示已启用的 Harness；追踪主力与默认委派分别设置"),
    (actions) => {
      tab.bigButton(actions, t("重新检测 Harness"), () => p.redetectHarnesses?.(), "ad-btn--compact ad-btn--ghost");
    },
    { collapsible: { key: "default-target", defaultOpen: true, count: targetAgents.length } },
  );
  const targetRow = destinations.createDiv({ cls: "ad-targetpick" });
  const targetHints = {
    claude: t("桌面版 / 后台"),
    codex: t("桌面版 / 终端"),
    qoder: t("桌面版 / CLI"),
    workbuddy: t("CodeBuddy CLI / 客户端交接"),
    teleagent: t("客户端交接"),
    antigravity: t("agy CLI / 终端"),
    t3code: t("t3 CLI / 桌面版"),
    dsh: t("ACP / 自带账号"),
    opencode: t("ACP / 终端"),
    hermes: t("ACP / 终端"),
    minimax: t("ACP / 终端"),
    gemini: t("ACP / 终端"),
    cursor: t("ACP / 桌面交接"),
    trae: t("ACP / 桌面交接"),
    kimicode: t("ACP / 桌面交接"),
  };
  for (const id of targetAgents) {
    const a = AGENTS[id];
    const { selectable, reason } = defaultTargetState(id, d[id]);
    const on = selectable && p.defaultTarget() === id;
    const item = targetRow.createDiv({ cls: "ad-settings-target" });
    item.dataset.agent = id;
    tab.sortHandle(item, targetRow, "delegation", id);
    const b = item.createEl(selectable ? "button" : "div", { cls: "ad-target" + (on ? " is-on" : "") + (selectable ? "" : " is-disabled"), attr: { "data-agent": id } });
    if (selectable) b.setAttribute("aria-pressed", String(on));
    else b.setAttribute("aria-disabled", "true");
    if (reason) b.setAttribute("title", reason);
    b.style.setProperty("--ad-agent", a.color);
    b.style.setProperty("--ad-agent-soft", a.soft);
    agentIcon(b.createSpan({ cls: "ad-glyph" }), id);
    b.createSpan({ text: a.name });
    b.createSpan({ cls: "ad-target__hint", text: selectable ? (targetHints[id] || t("ACP / 自带账号")) : t("暂不支持委派") });
    if (reason) b.createSpan({ cls: "ad-target__reason", text: reason });
    if (selectable) b.onclick = async () => { d.target = id; await p.saveSettings(); tab.display(); };
  }
  if (!targetAgents.length) {
    destinations.createDiv({ cls: "ad-hint", text: t("当前没有已启用的可委派 Harness，点击「重新检测」或前往「记录 → 来源与扫描」开启。") });
  }
  tab.renderClientWikiHint(destinations);
  tab.agentReorder(targetRow, "delegation", ".ad-settings-target");

  // 2. 委派 → Agent 配置（按上方拖动顺序聚合为一个折叠列表，内嵌可用模型 + 底部自定义 ACP）
  const dModels = tab.modelsDraft();
  const allModels = typeof p.allModels === "function" ? p.allModels(dModels.custom) : [];
  const enabledSet = new Set(dModels.enabled);
  const q = tab.search.trim().toLowerCase();
  const filterActive = Boolean(q || tab.filter !== "all");
  const visibleModels = allModels.filter((m) => {
    if (tab.filter === "enabled" && !enabledSet.has(m.id)) return false;
    if (tab.filter === "reasoning" && !(m.tags || []).includes("Reasoning")) return false;
    if (tab.filter === "fast" && !(m.tags || []).includes("Fast")) return false;
    if (tab.filter === "vision" && !(m.tags || []).includes("Vision")) return false;
    if (q && !`${m.name} ${m.provider} ${(m.tags || []).join(" ")}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const pinnedModels = dModels.pinned.map((id) => visibleModels.find((m) => m.id === id)).filter(Boolean);
  const restModels = visibleModels.filter((m) => !dModels.pinned.includes(m.id));
  const rowsByAgent = new Map();
  for (const m of [...pinnedModels, ...restModels]) {
    if (!rowsByAgent.has(m.agent)) rowsByAgent.set(m.agent, []);
    rowsByAgent.get(m.agent).push(m);
  }
  const modelCtx = { draft: dModels, enabledSet, rowsByAgent, filterActive };

  const acpSpecs = {
    dsh: {
      id: "dsh",
      title: "DeepSeek Harness",
      sub: "",
      moreKey: "dsh-more",
      defaultEffort: "high",
      pathHint: t("留空自动查找"),
      pathPlaceholder: t("自动查找"),
      cwdHint: t("留空使用库根目录"),
      trimExtraArgs: false,
      refreshLabel: t("读取 Harness 可用模型"),
      refreshNotice: (n) => t("已读取 {n} 个模型，包含 Harness 中配置的自定义模型", { n }),
      checkLabel: t("检查 dsh"),
    },
    antigravity: {
      id: "antigravity",
      title: "Antigravity",
      sub: t("通过官方 agy CLI 后台委派，也可在终端交互运行"),
      moreKey: "agy-more",
      pathLabel: t("agy 程序路径"),
      pathHint: t("留空自动查找，例如 ~/.local/bin/agy"),
      extraArgsLabel: t("额外 CLI 参数"),
      refreshLabel: t("读取 Antigravity 可用模型"),
      checkLabel: t("检查 agy"),
    },
    opencode: {
      id: "opencode",
      title: "OpenCode",
      sub: t("通过 OpenCode.app 内置的 opencode-cli acp 后台委派，也可打开桌面端或终端"),
      moreKey: "opencode-more",
      openDesktopToggle: true,
      pathHint: t("留空自动查找（含 OpenCode.app 内置 CLI）"),
      refreshLabel: t("读取 OpenCode 可用模型"),
      checkLabel: t("检查 opencode"),
    },
    hermes: {
      id: "hermes",
      title: "Hermes Agent",
      sub: t("通过 hermes-acp 后台委派，也可在终端用 hermes chat / --resume 续聊"),
      moreKey: "hermes-more",
      defaultEffort: "medium",
      pathHint: t("留空自动查找 hermes-acp（或填 hermes）"),
      refreshLabel: t("读取 Hermes 可用模型"),
      checkLabel: t("检查 hermes-acp"),
    },
    minimax: {
      id: "minimax",
      title: "MiniMax Code",
      sub: t("追踪桌面版与 CLI 会话；装有 mcode CLI 时支持 mcode acp 后台委派与终端续聊"),
      moreKey: "minimax-more",
      openDesktopToggle: true,
      defaultEffort: "medium",
      pathHint: t("留空自动查找 mcode（~/.minimax-code/bin/mcode 或 PATH）"),
      refreshLabel: t("读取 MiniMax 可用模型"),
      checkLabel: t("检查 mcode"),
    },
    cursor: {
      id: "cursor",
      title: "Grok Build",
      sub: t("装有 Grok Build / Cursor CLI（agent）时支持 agent acp 后台委派；未装 CLI 时自动复制任务并打开桌面端交接"),
      moreKey: "cursor-more",
      pathHint: t("留空自动查找 agent / cursor-agent"),
      refreshLabel: t("读取 Grok Build 可用模型"),
      checkLabel: t("检查 agent"),
    },
    trae: {
      id: "trae",
      title: "Trae",
      sub: t("装有 Trae CLI（traecli）时支持 traecli acp serve 后台委派；未装 CLI 时自动复制任务并打开桌面端交接"),
      moreKey: "trae-more",
      pathHint: t("留空自动查找 traecli / trae-cli"),
      refreshLabel: t("读取 Trae 可用模型"),
      checkLabel: t("检查 traecli"),
    },
    kimicode: {
      id: "kimicode",
      title: "Kimi Code",
      sub: t("装有 Kimi Code CLI（kimi）时支持 kimi acp 后台委派；未装 CLI 时自动复制任务并打开桌面端交接"),
      moreKey: "kimicode-more",
      defaultEffort: "high",
      pathHint: t("留空自动查找 kimi / kimi-code"),
      refreshLabel: t("读取 Kimi Code 可用模型"),
      checkLabel: t("检查 kimi"),
    },
    workbuddy: {
      id: "workbuddy",
      title: "WorkBuddy",
      sub: t("装有 CodeBuddy CLI（codebuddy）时支持 codebuddy --acp 后台委派：这是 CLI 会话，记在 WorkBuddy 名下（~/.codebuddy/projects），不会出现在 WorkBuddy 桌面版里；未装 CLI 时自动复制任务并打开桌面端交接"),
      moreKey: "workbuddy-more",
      pathHint: t("留空自动查找 codebuddy"),
      refreshLabel: t("读取 CodeBuddy 可用模型"),
      checkLabel: t("检查 codebuddy"),
    },
    gemini: {
      id: "gemini",
      title: "Gemini CLI",
      sub: t("通过 gemini --acp 后台委派，也可在终端用 gemini --resume 续聊"),
      moreKey: "gemini-more",
      pathHint: t("留空自动查找 gemini"),
      refreshLabel: t("读取 Gemini 可用模型"),
      checkLabel: t("检查 gemini"),
    },
  };
  const configuredIds = new Set(["claude", "codex", "qoder", "t3code", ...Object.keys(acpSpecs)]);
  const delegationOrder = settingsAgentOrder(s, "delegation", (id) => p.agentEnabled(id));
  const configurableCount = delegationOrder.filter((id) => p.agentEnabled(id) && configuredIds.has(id)).length;

  const agentConfigCard = tab.card(
    body,
    t("Agent 配置"),
    t("展开调整单个 Agent 的参数与可用模型；顺序与上方保持一致"),
    (actions) => {
      tab.bigButton(actions, "＋ " + t("添加模型"), () => new AddModelModal(tab.app, p, (m) => {
        tab.subOpen["agent-config"] = true;
        tab.subOpen[`models-${m.agent}`] = true;
        if (s.ui?.delegateGroups?.[m.agent]) s.ui.delegateGroups[m.agent].open = true;
        tab.persistModelsChange((store) => {
          store.custom.push(m);
          if (!store.enabled.includes(m.id)) store.enabled.push(m.id);
          if (!store.order.includes(m.id)) store.order.push(m.id);
        });
      }).open(), "ad-btn--soft ad-btn--compact");
    },
    {
      cls: "ad-models-card",
      collapsible: { key: "agent-config", defaultOpen: false, forceOpen: filterActive, count: configurableCount },
    },
  );

  const tools = agentConfigCard.createDiv({ cls: "ad-picker-tools" });
  const searchWrap = tools.createDiv({ cls: "ad-search" });
  searchWrap.createSpan({ cls: "ad-search__icon", text: "⌕" });
  const search = searchWrap.createEl("input", { cls: "ad-search__input", attr: { placeholder: t("搜索模型"), value: tab.search } });
  let composing = false;
  search.addEventListener?.("compositionstart", () => { composing = true; });
  search.addEventListener?.("compositionend", () => {
    composing = false;
    if (tab.search !== search.value) { tab.search = search.value; tab.display(); }
  });
  search.oninput = (e) => {
    if (composing || e?.isComposing) return;
    tab.search = search.value;
    tab.display();
  };
  const filters = agentConfigCard.createDiv({ cls: "ad-filters ad-filters--models" });
  for (const [id, label] of [["all", t("全部")], ["enabled", t("已启用")], ["reasoning", t("推理")], ["fast", t("快速")], ["vision", t("视觉")]]) {
    const b = filters.createEl("button", { cls: "ad-chip" + (tab.filter === id ? " is-on" : ""), text: label, attr: { "aria-pressed": String(tab.filter === id) } });
    b.onclick = () => { tab.filter = id; tab.display(); };
  }

  const agentList = agentConfigCard.createDiv({ cls: "ad-delegate-list" });
  const renderConfigurableAgent = (id) => {
    if (filterActive && !(rowsByAgent.get(id)?.length)) return false;
    if (id === "claude") {
      const claude = tab.agentCard(agentList, "claude", "Claude Code", "", { forceOpen: filterActive });
      tab.modelSelect(claude, "claude", p.defaultModel("claude"), (v) => { tab.setDefaultModel("claude", v); tab.display(); });
      tab.effortControl(claude, "claude", d.claude.effort, (v) => { tab.setDefaultEffort("claude", v); tab.display(); });
      tab.rowSegmented(claude, t("权限模式（默认）"), t("plan：规划；auto：自动判断；acceptEdits：允许修改文件；manual：每步都问。派发时可以在确认框里临时改"), CLAUDE_PERMISSIONS, d.claude.permission, (v) => { d.claude.permission = v; p.saveSettings(); tab.display(); });
      tab.renderAgentModels(claude, "claude", modelCtx);
      const claudeMore = tab.subDetails(claude, "claude-more", t("更多设置"));
      tab.rowText(claudeMore, t("命令行路径"), t("留空自动查找"), d.claude.path || "", t("自动查找"), (v) => { d.claude.path = v.trim(); p.saveSettings(); }, "ad-input--wide");
      tab.rowText(claudeMore, t("工作目录"), t("留空使用库根目录"), d.claude.cwd, t("留空 = 库根目录"), (v) => { d.claude.cwd = v.trim(); p.saveSettings(); }, "ad-input--wide");
      tab.rowToggle(claudeMore, t("完成后自动在桌面版打开"), "", d.claude.openDesktop === true, (v) => { d.claude.openDesktop = v; p.saveSettings(); });
      tab.rowToggle(claudeMore, t("把当前库也加进可读目录"), "", d.claude.addVault !== false, (v) => { d.claude.addVault = v; p.saveSettings(); });
      tab.rowToggle(claudeMore, t("库没被信任时自动换个目录"), t("使用已信任目录，并添加当前库的访问路径"), d.claude.autoTrustedCwd !== false, (v) => { d.claude.autoTrustedCwd = v; p.saveSettings(); });
      tab.rowToggle(claudeMore, t("使用 claude --bg 后台服务"), t("由 Claude 后台服务管理会话"), d.claude.useBackground === true, (v) => { d.claude.useBackground = v; p.saveSettings(); });
      tab.rowText(claudeMore, t("额外参数"), t("传给 Claude CLI 的参数"), d.claude.extraArgs, t("可留空"), (v) => { d.claude.extraArgs = v; p.saveSettings(); }, "ad-input--wide");
      const test = claudeMore.createDiv({ cls: "ad-btnrow" });
      tab.bigButton(test, t("检查 claude"), async () => { const r = await p.checkBinary("claude"); new Notice(r, 6000); });
      tab.bigButton(test, t("在终端里续这个目录"), () => p.openTerminalAt(d.claude.cwd || p.vaultPath, "claude"));
      claude.appendChild(claudeMore.parentElement);
      return true;
    }
    if (id === "codex") {
      const codex = tab.agentCard(agentList, "codex", "Codex", "", { forceOpen: filterActive });
      tab.rowSegmented(codex, t("派发到"), "", [{ id: "desktop", label: t("Codex 桌面版") }, { id: "terminal", label: t("终端") }], d.codex.transport || "desktop", (v) => { d.codex.transport = v; p.saveSettings(); tab.display(); });
      tab.modelSelect(codex, "codex", p.defaultModel("codex"), (v) => { tab.setDefaultModel("codex", v); tab.display(); });
      tab.effortControl(codex, "codex", d.codex.effort, (v) => { tab.setDefaultEffort("codex", v); tab.display(); });
      tab.rowSegmented(codex, t("沙箱模式（默认）"), t("read-only：只读；workspace-write：只改工作目录；danger-full-access：完全权限。派发时可以在确认框里临时改"), CODEX_SANDBOXES, d.codex.sandbox || "workspace-write", (v) => { d.codex.sandbox = v; p.saveSettings(); tab.display(); });
      tab.renderAgentModels(codex, "codex", modelCtx);
      const codexMore = tab.subDetails(codex, "codex-more", t("更多设置"));
      for (const [key, label, hint] of [["path", t("codex 程序路径"), t("桌面模式留空优先使用 Desktop 自带程序；终端模式从 PATH 查找")], ["cwd", t("工作目录"), t("留空 = 库根目录")]]) {
        tab.rowText(codexMore, label, hint, d.codex[key], hint, (v) => { d.codex[key] = v.trim(); p.saveSettings(); }, "ad-input--wide");
      }
      tab.bigButton(codexMore.createDiv({ cls: "ad-btnrow" }), t("检查 codex"), async () => new Notice(await p.checkBinary("codex"), 6000));
      tab.rowToggle(codexMore, t("把会话归到 Codex 项目"), t("同目录已有项目就复用，没有就用项目名建一个；项目接口是实验性的，失败时按原样派发"), d.codex.project !== false, (v) => { d.codex.project = v; p.saveSettings(); });
      codex.appendChild(codexMore.parentElement);
      return true;
    }
    if (id === "qoder") {
      const qoder = tab.agentCard(agentList, "qoder", "Qoder", t("已登录 qodercli 时后台直接执行；未登录时自动复制任务并打开 Qoder 桌面版交接"), { forceOpen: filterActive });
      tab.modelSelect(qoder, "qoder", p.defaultModel("qoder"), (v) => { tab.setDefaultModel("qoder", v); tab.display(); });
      tab.effortControl(qoder, "qoder", d.qoder.effort, (v) => { tab.setDefaultEffort("qoder", v); tab.display(); });
      tab.rowSegmented(qoder, t("权限模式（默认）"), t("plan：规划；auto：自动判断；acceptEdits：允许修改文件；manual：每步都问。派发时可以在确认框里临时改"), CLAUDE_PERMISSIONS, d.qoder.permission, (v) => { d.qoder.permission = v; p.saveSettings(); tab.display(); });
      tab.renderAgentModels(qoder, "qoder", modelCtx);
      const qoderMore = tab.subDetails(qoder, "qoder-more", t("更多设置"));
      for (const [key, label, hint] of [["path", t("命令行路径"), t("留空自动查找（~/.qoder/bin/qodercli/qodercli）")], ["cwd", t("工作目录"), t("留空 = 库根目录")], ["extraArgs", t("额外参数"), t("可留空")]]) {
        tab.rowText(qoderMore, label, hint, d.qoder[key] || "", hint, (v) => { d.qoder[key] = v.trim(); p.saveSettings(); }, "ad-input--wide");
      }
      const qtest = qoderMore.createDiv({ cls: "ad-btnrow" });
      tab.bigButton(qtest, t("检查 qoder"), async () => new Notice(await p.checkBinary("qoder"), 6000));
      tab.bigButton(qtest, t("登录 qoder CLI"), () => p.openTerminalAt(d.qoder.cwd || p.vaultPath, "qoder login"));
      qoder.appendChild(qoderMore.parentElement);
      return true;
    }
    if (id === "t3code") {
      if (filterActive) return false;
      const t3Cfg = (d.t3code ||= { ...DEFAULTS.delegate.t3code });
      const t3Card = tab.agentCard(agentList, "t3code", "T3 Code", t("通过 t3 CLI 后台委派与应用内续聊；模型在 T3 Code 客户端选择"));
      tab.rowToggle(t3Card, t("完成后自动在桌面版打开"), "", t3Cfg.openDesktop === true, (v) => { t3Cfg.openDesktop = v; p.saveSettings(); t3Card._refreshPills?.(); });
      const t3More = tab.subDetails(t3Card, "t3code-more", t("更多设置"));
      tab.rowText(t3More, t("t3 程序路径"), t("留空自动查找"), t3Cfg.path || "", t("自动查找"), (v) => { t3Cfg.path = v.trim(); p.saveSettings(); }, "ad-input--wide");
      tab.rowText(t3More, t("工作目录"), t("留空使用库根目录"), t3Cfg.cwd || "", t("留空 = 库根目录"), (v) => { t3Cfg.cwd = v.trim(); p.saveSettings(); }, "ad-input--wide");
      tab.rowText(t3More, t("额外参数"), t("传给 t3 CLI 的参数"), t3Cfg.extraArgs || "", t("可留空"), (v) => { t3Cfg.extraArgs = v; p.saveSettings(); }, "ad-input--wide");
      tab.bigButton(t3More.createDiv({ cls: "ad-btnrow" }), t("检查 t3"), async () => new Notice(await p.checkBinary("t3code"), 6000));
      t3Card.appendChild(t3More.parentElement);
      return true;
    }
    const spec = acpSpecs[id];
    if (spec) {
      tab.renderAcpCard(agentList, (d[spec.id] ||= { ...DEFAULTS.delegate[spec.id] }), spec, modelCtx);
      return true;
    }
    return false;
  };

  let hasConfiguredAgents = false;
  for (const id of delegationOrder) {
    if (!p.agentEnabled(id)) continue;
    if (renderConfigurableAgent(id)) hasConfiguredAgents = true;
  }
  if (!hasConfiguredAgents) {
    if (filterActive) {
      agentList.createDiv({ cls: "ad-empty ad-empty--small", text: t("没有符合条件的模型") });
    } else {
      agentList.createDiv({ cls: "ad-delegate-empty", text: t("当前没有已启用的可委派 Agent。") });
    }
  }

  if (!filterActive) {
    const passiveAgents = delegationOrder
      .filter((id) => p.agentEnabled(id) && !AGENTS[id]?.customAcp && !configuredIds.has(id));
    if (passiveAgents.length) {
      const passive = agentConfigCard.createEl("details", { cls: "ad-subdetails ad-delegate-passive" });
      passive.dataset.section = "passive-agents";
      passive.open = tab.subOpen["passive-agents"] ?? false;
      passive.ontoggle = () => { if (passive.isConnected) tab.subOpen["passive-agents"] = passive.open; };
      const sum = passive.createEl("summary", { cls: "ad-subdetails__head ad-delegate-passive__head" });
      sum.createSpan({ cls: "ad-delegate-passive__title", text: t("仅客户端交接 / 追踪") });
      sum.createSpan({ cls: "ad-delegate-passive__count", text: String(passiveAgents.length) });
      const passiveBody = passive.createDiv({ cls: "ad-subdetails__body" });
      for (const id of passiveAgents) {
        const desc = id === "teleagent"
          ? t("客户端复制 / 填入交接 · 暂不支持后台委派")
          : t("会话追踪与记录（暂不支持后台委派）");
        const r = tab.row(passiveBody, AGENTS[id].name, "", desc);
        r.dataset.agent = id;
      }
    }
    tab.renderCustomAcpSection(agentConfigCard);
  }

  // 3. 委派 → 路由与发送规则（项目目录路由 + 补全 / 前后缀 / 附加要求）
  const routingCard = tab.card(
    body,
    t("路由与发送规则"),
    t("项目目录自动路由、@ 候选菜单、附加要求与提示词前后缀"),
  );
  tab.rowToggle(routingCard, t("按项目文件夹派活"), t("从笔记认出项目后，派到这个项目的目录；认不出再用各 Agent 的默认目录或库根"), s.autoProjectFolder !== false, (v) => { s.autoProjectFolder = v; p.saveSettings(); });
  tab.rowToggle(routingCard, t("输入时显示候选菜单"), t("输入触发符选择 Agent、模型和强度"), d.mentionSuggest !== false, (v) => { d.mentionSuggest = v; p.saveSettings(); });
  tab.rowToggle(routingCard, t("委派附加要求"), t("追加到每次委派消息末尾"), d.confirmFirst !== false, (v) => { d.confirmFirst = v; p.saveSettings(); });

  const projCount = projectFolderEntries(s).length;
  const projectBox = tab.subDetails(routingCard, "project-folders", t("项目文件夹（{n}）", { n: projCount }));
  projectBox.createDiv({
    cls: "ad-hint",
    text: t("派活时按项目选目录；笔记里的双链、路径或「项目 -> 标题」也能认出项目，笔记项目优先于各 Agent 的默认目录。Codex 会把会话归到同名项目。"),
  });
  tab.renderProjectFolders(projectBox);

  const rulesMore = tab.subDetails(routingCard, "rules-more", t("更多设置"));
  tab.rowToggle(rulesMore, t("非日记笔记的派发也记进当天日记"), t("默认不记，结论仍写回原笔记；打开后和普通会话一样进当天日记（开启后不重复挂镜像）"), s.noteDispatchJournal === true, (v) => { s.noteDispatchJournal = v; p.saveSettings(); });
  tab.rowToggle(rulesMore, t("非日记笔记派发在当天日记挂镜像"), t("在当天日记 AI 区插入 - ![[项目笔记#^块号]]，方便在日记和螺旋日程里直接查看并联动"), s.noteDispatchMirror !== false, (v) => { s.noteDispatchMirror = v; p.saveSettings(); });
  tab.rowToggle(rulesMore, t("外部会话自动挂镜像到同名项目笔记"), t("自动记日记捕获到已登记项目文件夹的外部会话时，往同名项目笔记追加 - ![[日记#^块号]]"), s.projectNoteAutoLink === true, (v) => { s.projectNoteAutoLink = v; p.saveSettings(); });
  tab.rowText(rulesMore, t("触发符号"), t("默认 @，前面需空格"), d.mentionTrigger || "@", "@", (v) => {
    const trigger = v.trim();
    if (!trigger || /[\s`\p{L}\p{N}]/u.test(trigger)) { new Notice(t("请填写不含空格、字母、数字或反引号的符号")); return; }
    d.mentionTrigger = trigger; p.saveSettings();
  });
  const pre = rulesMore.createDiv({ cls: "ad-field" });
  pre.createDiv({ cls: "ad-field__label", text: t("前缀") });
  const preTa = pre.createEl("textarea", { cls: "ad-textarea", attr: { placeholder: t("例如：先读一下相关文件，再动手。"), rows: "2" } });
  preTa.value = d.promptPrefix || "";
  preTa.onchange = () => { d.promptPrefix = preTa.value; p.saveSettings(); };
  const suf = rulesMore.createDiv({ cls: "ad-field" });
  suf.createDiv({ cls: "ad-field__label", text: t("后缀") });
  const sufTa = suf.createEl("textarea", { cls: "ad-textarea", attr: { placeholder: t("例如：做完把改动文件列出来。"), rows: "2" } });
  sufTa.value = d.promptSuffix || "";
  sufTa.onchange = () => { d.promptSuffix = sufTa.value; p.saveSettings(); };
  const confirm = rulesMore.createDiv({ cls: "ad-field" });
  confirm.createDiv({ cls: "ad-field__label", text: t("附加要求正文（可自定义）") });
  const confirmTa = confirm.createEl("textarea", { cls: "ad-textarea", attr: { rows: "5" } });
  confirmTa.value = d.confirmFirstPrompt ?? DEFAULTS.delegate.confirmFirstPrompt;
  confirmTa.onchange = () => { d.confirmFirstPrompt = confirmTa.value; p.saveSettings(); };
  const excluded = rulesMore.createDiv({ cls: "ad-field" });
  excluded.createDiv({ cls: "ad-field__label", text: t("不注入目录（每行一个）") });
  const excludedTa = excluded.createEl("textarea", { cls: "ad-textarea", attr: { placeholder: t("例如：私密日记（每行一个路径）"), rows: "2" } });
  excludedTa.value = Array.isArray(d.excludedDirs) ? d.excludedDirs.join("\n") : String(d.excludedDirs || "");
  excludedTa.onchange = () => {
    d.excludedDirs = excludedTa.value.split(/[\n,;]+/).map((line) => line.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
    p.saveSettings();
  };

  // 4. 委派 → 多任务与终端
  const stewardNow = s.projectTeams?.stewards?.default || {};
  const stewardAgentVal = stewardNow.enabled === false || !stewardNow.agent || !p.agentEnabled(stewardNow.agent) ? "off" : stewardNow.agent;
  const showTerminal = cliHandoffAgents().some((id) => p.agentEnabled(id));
  const opsCard = tab.card(body, t("多任务与终端"), t("看板多任务波次汇总与交互式终端委派"));
  tab.rowToggle(opsCard, t("日记任务定时派发"), t("开启后，在日记写 - TODO 09:00 @codex核对数据。Obsidian 须在预约分钟运行，错过后可手动派发。"), s.scheduleEnabledAt > 0, (enabled) => {
    s.scheduleEnabledAt = enabled ? Date.now() : 0;
    p.saveSettings();
  });
  tab.rowSelect(
    opsCard,
    t("主线槽位上限"),
    t("主线活跃会话达上限时，派发确认窗会提示可先暂存为 todo4AI 待派发任务；选「关闭」不限制"),
    [
      { id: "0", label: t("关闭") },
      { id: "2", label: t("2 条主线") },
      { id: "3", label: t("3 条主线（默认）") },
      { id: "4", label: t("4 条主线") },
      { id: "5", label: t("5 条主线") },
    ],
    String(resolveWipLimit(s)),
    (v) => {
      (s.ui ||= {}).wipLimit = Number(v);
      p.saveSettings();
      p.refreshUI?.();
    },
  );
  tab.rowSelect(
    opsCard,
    t("管家 Agent"),
    t("看板一次派发多条任务时自动汇总进度；选「关闭」就不起管家会话，避免占错配额"),
    [{ id: "off", label: t("关闭") }, ...settingsAgentOrder(s, "delegation", (id) => p.agentEnabled(id) && delegateAgents().includes(id) && !AGENTS[id]?.trackingOnly).filter((id) => p.agentEnabled(id) && delegateAgents().includes(id) && !AGENTS[id]?.trackingOnly).map((id) => ({ id, label: AGENTS[id].name }))],
    stewardAgentVal,
    (v) => {
      s.projectTeams ||= {};
      s.projectTeams.stewards ||= {};
      s.projectTeams.stewards.default = v === "off" ? { enabled: false } : { enabled: true, agent: v };
      p.saveSettings();
    },
  );
  tab.rowToggle(opsCard, t("管家中途看护"), t("每 5 分钟看一眼波次：有会话 15 分钟没有输出，就提醒一次并写回子卡。默认关"), s.stewardWatch === true, (v) => {
    s.stewardWatch = v;
    p.saveSettings();
    p.startStewardWatch?.();
  });
  if (showTerminal) {
    const termSupportedIds = cliHandoffAgents().filter((id) => p.agentEnabled(id));
    const termList = (termSupportedIds.length ? termSupportedIds : cliHandoffAgents())
      .map((id) => AGENTS[id]?.name || id)
      .join("、");
    const terminalOptions = getTerminalOptions();
    const preference = s.cliTerminal || "auto";
    const selectedTerminal = terminalOptions.some((option) => option.id === preference) ? preference : "terminal";
    tab.rowSelect(opsCard, t("主力终端"), t("用于终端委派和恢复会话"), terminalOptions, selectedTerminal, (v) => { s.cliTerminal = v; p.saveSettings(); tab.display(); });
    tab.rowToggle(opsCard, t("默认在终端委派"), t("适用于 {agents}", { agents: termList }), !!s.delegateInTerminal, (v) => { s.delegateInTerminal = v; p.saveSettings(); p.refreshUI(); });
  }
}

export function renderProjectFolders(tab, card) {
  const p = tab.plugin;
  const folders = (p.settings.projectFolders ||= {});
  const entries = projectFolderEntries(p.settings);
  if (!entries.length) {
    card.createDiv({ cls: "ad-hint", text: t("还没有登记。在委派对话框里填一次目录，就会按项目名记住；也可以在这里直接加。") });
  } else {
    const listEl = card.createDiv({ cls: "ad-proj-list" });
    for (const e of entries) {
      const item = listEl.createDiv({ cls: "ad-proj-item" });
      item.createSpan({ cls: "ad-proj-item__name", text: e.name });
      const input = item.createEl("input", { cls: "ad-input", attr: { type: "text", value: e.path } });
      input.onchange = () => {
        if (!folderExists(input.value)) { new Notice(t("目录不存在：{path}", { path: input.value })); return; }
        folders[e.name] = normalizeProjectFolder(input.value);
        p.saveSettings();
        tab.display();
      };
      const remove = item.createEl("button", { cls: "ad-btn ad-btn--ghost ad-btn--compact", text: t("移除"), attr: { type: "button" } });
      remove.onclick = () => { delete folders[e.name]; p.saveSettings(); tab.display(); };
    }
  }
  const add = card.createDiv({ cls: "ad-proj-add" });
  const name = add.createEl("input", { cls: "ad-input ad-proj-add__name", attr: { type: "text", placeholder: t("项目名") } });
  const dir = add.createEl("input", { cls: "ad-input ad-proj-add__dir", attr: { type: "text", placeholder: t("例如：~/claude/agent-deck") } });
  const addBtns = add.createDiv({ cls: "ad-proj-add__btns" });
  if (canPickNativeFolder()) {
    const browse = addBtns.createEl("button", { cls: "ad-btn ad-btn--ghost ad-btn--compact", text: t("浏览…"), attr: { type: "button" } });
    browse.onclick = async () => {
      const picked = await pickNativeFolder(dir.value || p.vaultPath || "");
      if (!picked) return;
      dir.value = picked;
      if (!name.value.trim()) name.value = picked.split("/").pop() || "";
    };
  }
  const addBtn = addBtns.createEl("button", { cls: "ad-btn ad-btn--soft ad-btn--compact", text: t("登记"), attr: { type: "button" } });
  addBtn.onclick = () => {
    const label = name.value.trim();
    const folder = normalizeProjectFolder(dir.value);
    if (!label || !folder) { new Notice(t("项目名和目录都要填")); return; }
    if (!folderExists(folder)) { new Notice(t("目录不存在：{path}", { path: folder })); return; }
    folders[label] = folder;
    p.saveSettings();
    tab.display();
  };
  const suggestions = (p.projectFolderSuggestions?.(6) || [])
    .filter((s) => s?.path && !entries.some((e) => sameFolder(e.path, s.path)));
  if (suggestions.length) {
    const suggBox = card.createDiv({ cls: "ad-proj-suggs" });
    suggBox.createDiv({ cls: "ad-hint", text: t("最近在会话里用过的目录（点一下直接登记）：") });
    const chipRow = suggBox.createDiv({ cls: "ad-proj-suggs__chips" });
    for (const s of suggestions) {
      const btn = chipRow.createEl("button", {
        cls: "ad-btn ad-btn--ghost ad-btn--compact ad-proj-chip",
        text: `+ ${s.name} · ${s.path}`,
        attr: { type: "button", title: s.path },
      });
      btn.onclick = () => {
        folders[s.name] = s.path;
        p.saveSettings();
        tab.display();
      };
    }
  }
}

export function setDefaultModel(tab, agent, value) {
  const s = resolveKernelContext(tab.plugin).host.settings;
  s.delegate[agent].model = value;
  if (value && !s.models.enabled.includes(value)) s.models.enabled.push(value);
  if (tab.draft && value && !tab.draft.enabled.includes(value)) tab.draft.enabled.push(value);
  return resolveKernelContext(tab.plugin).host.saveSettings();
}

export function setDefaultEffort(tab, agent, value) {
  const s = resolveKernelContext(tab.plugin).host.settings;
  s.delegate[agent].effort = value;
  return resolveKernelContext(tab.plugin).host.saveSettings();
}

export function jumpToAgentModels(tab, agent) {
  const ui = (resolveKernelContext(tab.plugin).host.settings.ui ||= {});
  if (ui.delegateGroups?.[agent]) ui.delegateGroups[agent].open = true;
  if (ui.modelGroups?.[agent]) ui.modelGroups[agent].open = true;
  tab.subOpen["agent-config"] = true;
  tab.subOpen[`models-${agent}`] = true;
  tab.filter = "all";
  tab.search = "";
  tab._scrollToModels = agent;
  tab.display();
}

export function modelSelect(tab, parent, agent, value, onChange) {
  const all = resolveKernelContext(tab.plugin).tracking.modelsFor(agent);
  const enabled = all.filter((m) => resolveKernelContext(tab.plugin).tracking.modelEnabled(m.id));
  const models = agent === "codex" ? [...all] : [...enabled];
  if (value && !models.some((m) => m.id === value)) models.push(resolveKernelContext(tab.plugin).tracking.modelById(value) || { id: value, name: value });
  const hasDefaultEntry = models.some((m) => m.id === `${agent}-default` || m.id === "");
  const options = [
    ...(hasDefaultEntry ? [] : [{ id: "", label: t("不指定（使用当前默认模型）") }]),
    ...models.map((m) => ({ id: m.id, label: m.name })),
  ];
  const selected = options.some((o) => o.id === value) ? value : (options[0]?.id ?? "");
  return tab.row(parent, t("默认模型"), "", (rr) => {
    tab.selectInput(rr, options, selected, onChange);
  });
}

export function effortControl(tab, parent, agent, value, onChange) {
  tab.row(parent, t("默认强度"), "", (right) => {
    const wrap = right.createDiv({ cls: "ad-effort" });
    const opts = EFFORTS[agent] || EFFORTS.claude;
    const track = wrap.createDiv({ cls: "ad-effort__track" });
    const fill = track.createDiv({ cls: "ad-effort__fill" });
    const stops = track.createDiv({ cls: "ad-effort__stops" });
    const idx = Math.max(0, opts.findIndex((x) => x.id === value));
    fill.style.width = `${(idx / Math.max(1, opts.length - 1)) * 100}%`;
    opts.forEach((o, i) => {
      const b = stops.createEl("button", { cls: "ad-effort__stop" + (o.id === value ? " is-on" : ""), attr: { "aria-label": o.label, "aria-pressed": String(o.id === value) } });
      b.createSpan({ cls: "ad-effort__dot" });
      b.onclick = () => onChange(o.id);
      wrap.createEl("span", { cls: "ad-effort__lab", attr: { style: `left:${(i / Math.max(1, opts.length - 1)) * 100}%` }, text: o.label });
    });
  });
}

export function modelsDraft(tab) {
  if (!tab.draft) tab.draft = catalogSnapshot(resolveKernelContext(tab.plugin).host.settings.models);
  if (!tab.draft.enabled) tab.draft.enabled = [];
  if (!tab.draft.pinned) tab.draft.pinned = [];
  if (!tab.draft.order) tab.draft.order = [];
  if (!tab.draft.custom) tab.draft.custom = [];
  return tab.draft;
}

export function isDraftDirty(tab) {
  if (!tab.draft) return false;
  return JSON.stringify(catalogSnapshot(tab.draft)) !== JSON.stringify(catalogSnapshot(resolveKernelContext(tab.plugin).host.settings.models));
}

export function discardDraft(tab) {
  tab.draft = catalogSnapshot(resolveKernelContext(tab.plugin).host.settings.models);
  tab.display();
}

export async function persistModelsChange(tab, mutator) {
  const p = tab.plugin;
  const m = (p.settings.models ||= {});
  m.enabled = Array.isArray(m.enabled) ? m.enabled : [];
  m.pinned = Array.isArray(m.pinned) ? m.pinned : [];
  m.order = Array.isArray(m.order) ? m.order : [];
  m.custom = Array.isArray(m.custom) ? m.custom : [];
  mutator(m);
  for (const agent of delegateAgents()) {
    const cur = p.defaultModel ? p.defaultModel(agent) : p.settings.delegate?.[agent]?.model;
    if (!cur) continue;
    const exists = p.modelsFor ? p.modelsFor(agent).some((x) => x.id === cur) : true;
    if (!m.enabled.includes(cur) || !exists) {
      const enabledForAgent = (p.modelsFor ? p.modelsFor(agent) : []).filter((x) => m.enabled.includes(x.id));
      const fallback = enabledForAgent.find((x) => x.id === `${agent}-default`)?.id || enabledForAgent[0]?.id || "";
      if (p.settings.delegate?.[agent]) p.settings.delegate[agent].model = fallback;
    }
  }
  tab.draft = catalogSnapshot(m);
  try {
    await p.saveSettings();
  } catch (e) {
    new Notice(t("保存模型设置失败：{error}", { error: e?.message || String(e) }), 6000);
  }
  tab.display();
}

export function renderCustomAcpSection(tab, parent) {
  const p = tab.plugin;
  const s = p.settings;
  const list = (s.customAcpAgents ||= []);
  const persist = () => {
    p.syncCustomAcpAgents?.();
    syncDelegationSettings(s, s);
    p.saveSettings();
    p.refreshUI?.();
    tab.display();
  };
  const box = tab.subDetails(parent, "custom-acp", t("自定义 ACP Agent"), false, "", {
    cls: "ad-custom-acp",
    count: list.length,
    sub: t("填写任意兼容 ACP 协议的 CLI 命令、参数与环境变量即可接入后台委派与应用内续聊，环境变量值支持 secret:KEY / env:VAR"),
    renderRight: (actions) => {
      tab.bigButton(actions, t("+ 添加自定义 ACP Agent"), () => new CustomAcpAgentModal(tab.app, null, list, (entry) => {
        list.push(entry);
        tab.subOpen["custom-acp"] = true;
        persist();
      }).open(), "ad-btn--soft ad-btn--compact");
    },
  });
  if (!list.length) {
    box.createDiv({ cls: "ad-hint", text: t("尚未添加自定义 ACP Agent（可接入 Kiro、Mistral Vibe、Pi 等任意 ACP 命令）") });
    return;
  }
  const listEl = box.createDiv({ cls: "ad-custom-acp__list" });
  for (const entry of list) {
    const item = listEl.createDiv({ cls: "ad-custom-acp__item" });
    const info = item.createDiv({ cls: "ad-custom-acp__info" });
    const top = info.createDiv({ cls: "ad-custom-acp__top" });
    top.createSpan({ cls: "ad-custom-acp__name", text: entry.name || entry.id });
    top.createSpan({ cls: "ad-delegate-pill", text: `@${entry.id}` });
    if (entry.autoApprove) top.createSpan({ cls: "ad-delegate-pill", text: t("自动允许") });
    info.createDiv({ cls: "ad-custom-acp__cmd", text: `${entry.command}${entry.args ? " " + entry.args : ""}` });
    const actions = item.createDiv({ cls: "ad-custom-acp__actions" });
    tab.toggle(actions, entry.enabled !== false, (v) => { entry.enabled = v; persist(); });
    tab.bigButton(actions, t("检查"), async () => new Notice(await p.checkBinary(entry.id), 6000), "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("编辑"), () => new CustomAcpAgentModal(tab.app, entry, list, (next) => {
      Object.assign(entry, next);
      persist();
    }).open(), "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("删除"), () => {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (s.agents) delete s.agents[entry.id];
      if (s.delegate) delete s.delegate[entry.id];
      persist();
    }, "ad-btn--compact ad-btn--ghost");
  }
}

export function renderAgentModels(tab, parent, agent, modelCtx, { onRefresh = null, refreshTitle = "" } = {}) {
  const p = tab.plugin;
  const d = modelCtx.draft;
  const rows = modelCtx.rowsByAgent.get(agent) || [];
  const key = `models-${agent}`;
  const g = parent.createEl("details", { cls: "ad-modelgroup ad-agent-models" });
  g.dataset.agent = agent;
  g.open = modelCtx.filterActive ? true : (tab.subOpen[key] ?? false);
  g.ontoggle = () => {
    if (!g.isConnected || modelCtx.filterActive) return;
    tab.subOpen[key] = g.open;
  };
  const gh = g.createEl("summary", { cls: "ad-modelgroup__head" });
  gh.createSpan({ text: t("可用模型") });
  gh.createSpan({
    cls: "ad-muted",
    text: t("已启用 {n} / {total}", { n: rows.filter((m) => modelCtx.enabledSet.has(m.id)).length, total: rows.length }),
  });
  const actions = gh.createDiv({ cls: "ad-modelgroup__actions" });
  if (onRefresh) {
    const refreshBtn = actions.createEl("button", {
      cls: "ad-linkbtn",
      text: t("读取模型"),
      attr: { type: "button", title: refreshTitle || t("读取模型") },
    });
    refreshBtn.onclick = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      onRefresh();
    };
  }
  if (modelCatalogAgents().includes(agent)) {
    const addGroup = actions.createEl("button", { cls: "ad-linkbtn", text: "＋ " + t("添加"), attr: { type: "button" } });
    addGroup.onclick = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      new AddModelModal(tab.app, p, (m) => {
        tab.subOpen[key] = true;
        tab.persistModelsChange((store) => {
          store.custom.push(m);
          if (!store.enabled.includes(m.id)) store.enabled.push(m.id);
          if (!store.order.includes(m.id)) store.order.push(m.id);
        });
      }, null, { defaultAgent: agent }).open();
    };
  }
  if (rows.length) tab.groupAction(actions, rows, d);
  const bodyEl = g.createDiv({ cls: "ad-modelgroup__body" });
  if (!rows.length) {
    bodyEl.createDiv({ cls: "ad-hint", text: t("没有符合条件的模型") });
  } else {
    const defaultId = p.defaultModel(agent);
    for (const m of rows) tab.modelRow(bodyEl, m, d, agent, defaultId, d.pinned.includes(m.id));
  }
  return g;
}

export function groupAction(tab, head, rows, d) {
  const allOn = rows.every((m) => d.enabled.includes(m.id));
  const b = head.createEl("button", { cls: "ad-linkbtn", text: allOn ? t("全部关闭") : t("全部开启"), attr: { type: "button" } });
  b.onclick = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    const rowIds = new Set(rows.map((m) => m.id));
    tab.persistModelsChange((store) => {
      if (allOn) {
        store.enabled = store.enabled.filter((id) => !rowIds.has(id));
      } else {
        for (const id of rowIds) {
          if (!store.enabled.includes(id)) store.enabled.push(id);
        }
      }
    });
  };
}

export function modelRow(tab, parent, m, d, _agent, defaultId, pinned) {
  const on = d.enabled.includes(m.id);
  const row = parent.createDiv({ cls: "ad-modelrow" + (on ? "" : " is-off") });
  row.tabIndex = 0;
  row.dataset.id = m.id;
  const left = row.createDiv({ cls: "ad-modelrow__left" });
  const name = left.createDiv({ cls: "ad-modelrow__name" });
  name.createSpan({ text: m.name });
  if (pinned) name.createSpan({ cls: "ad-badge ad-badge--soft", text: t("置顶") });
  if (m.id === defaultId) name.createSpan({ cls: "ad-badge", text: t("默认") });
  const metaParts = [];
  if (m.context && m.context !== "—") metaParts.push({ cls: "", text: m.context });
  if (Number(m.strength) > 0) metaParts.push({ cls: "", text: strength(m.strength, true) });
  const tags = Array.isArray(m.tags) ? m.tags.filter(Boolean) : [];
  if (tags.length) metaParts.push({ cls: "tags", tags });
  if (m.cost) metaParts.push({ cls: "ad-cost", text: m.cost });
  if (metaParts.length) {
    const meta = left.createDiv({ cls: "ad-modelrow__meta" });
    metaParts.forEach((part, idx) => {
      if (idx > 0) meta.createSpan({ cls: "ad-dot", text: "·" });
      if (part.cls === "tags") {
        for (const tag of part.tags) meta.createSpan({ cls: "ad-cap", text: tag });
      } else if (part.cls) {
        meta.createSpan({ cls: part.cls, text: part.text });
      } else {
        meta.createSpan({ text: part.text });
      }
    });
  }
  const right = row.createDiv({ cls: "ad-modelrow__right" });
  tab.toggle(right, on, (v) => {
    tab.persistModelsChange((store) => {
      const i = store.enabled.indexOf(m.id);
      if (v && i < 0) store.enabled.push(m.id);
      if (!v && i >= 0) store.enabled.splice(i, 1);
    });
  });
  const more = right.createEl("button", { cls: "ad-morebtn", text: "⋯" });
  more.onclick = (e) => {
    e.stopPropagation();
    const menu = new Menu();
    menu.addItem((it) => it.setTitle(pinned ? t("取消置顶") : t("置顶")).setIcon(pinned ? "pin-off" : "pin").onClick(() => {
      tab.persistModelsChange((store) => {
        const i = store.pinned.indexOf(m.id);
        if (pinned && i >= 0) store.pinned.splice(i, 1);
        if (!pinned && i < 0) store.pinned.push(m.id);
      });
    }));
    menu.addItem((it) => it.setTitle(t("上移")).setIcon("arrow-up").onClick(() => tab.moveModel(d, m, -1)));
    menu.addItem((it) => it.setTitle(t("下移")).setIcon("arrow-down").onClick(() => tab.moveModel(d, m, 1)));
    if ((m.custom || d.custom.some((x) => x.id === m.id))) {
      menu.addItem((it) => it.setTitle(t("编辑模型")).setIcon("pencil").onClick(() => {
        new AddModelModal(tab.app, tab.plugin, (edited) => {
          tab.persistModelsChange((store) => {
            store.custom = store.custom.map((x) => x.id === m.id ? edited : x);
          });
        }, m).open();
      }));
      menu.addItem((it) => it.setTitle(t("移除")).setIcon("trash").onClick(() => {
        tab.persistModelsChange((store) => {
          store.custom = store.custom.filter((x) => x.id !== m.id);
          store.enabled = store.enabled.filter((x) => x !== m.id);
          store.pinned = store.pinned.filter((x) => x !== m.id);
        });
      }));
    }
    menu.showAtMouseEvent(e);
  };
  row.addEventListener("keydown", (e) => {
    if (!e.altKey) return;
    if (e.key === "ArrowUp") { e.preventDefault(); tab.moveModel(d, m, -1); }
    if (e.key === "ArrowDown") { e.preventDefault(); tab.moveModel(d, m, 1); }
  });
}

export function moveModel(tab, d, m, dir) {
  const order = d.order.length ? [...d.order] : resolveKernelContext(tab.plugin).tracking.allModels(d.custom).map((x) => x.id);
  const i = order.indexOf(m.id);
  if (i < 0) return;
  const j = i + dir;
  if (j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  tab.persistModelsChange((store) => { store.order = order; });
}

export function renderDraftBar(tab, parent) {
  if (!tab.isDraftDirty()) return;
  const bar = document.createElement("div");
  bar.className = "ad-draftbar ad-draftbar--inline";
  bar.createSpan({ cls: "ad-draftbar__text", text: t("未保存的更改") });
  const discard = bar.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("放弃更改") });
  discard.onclick = () => tab.discardDraft();
  const save = bar.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("保存 ⌘S") });
  save.onclick = () => tab.saveDraft();
  if (tab._draftBar) { try { tab._draftBar.remove(); } catch { /* gone */ } }
  tab._draftBar = bar;
  (parent || tab.containerEl).prepend(bar);
  if (!tab._draftKeyHandler && tab.app?.scope?.register) {
    tab._draftKeyHandler = true;
    tab.app.scope.register(["Mod"], "s", (e) => { if (tab.tab === "delegate" && tab.isDraftDirty()) { e.preventDefault(); tab.saveDraft(); } });
  }
}

export function saveDraft(tab) {
  if (!tab.draft) return;
  const p = tab.plugin;
  const snap = catalogSnapshot(tab.draft);
  const prevCustomIds = new Set((p.settings.models.custom || []).map((x) => x.id));
  const nextCustomIds = new Set(snap.custom.map((x) => x.id));
  p.settings.models.enabled = snap.enabled;
  p.settings.models.pinned = snap.pinned;
  p.settings.models.order = snap.order;
  p.settings.models.custom = snap.custom;
  for (const agent of delegateAgents()) {
    const cur = p.defaultModel ? p.defaultModel(agent) : p.settings.delegate[agent]?.model;
    if (cur && prevCustomIds.has(cur) && !nextCustomIds.has(cur)) {
      const fallback = DEFAULTS.delegate?.[agent]?.model ?? "";
      p.settings.delegate[agent].model = fallback;
    }
    const active = p.defaultModel ? p.defaultModel(agent) : p.settings.delegate[agent]?.model;
    if (active && !p.settings.models.enabled.includes(active)) {
      const enabledForAgent = p.modelsFor ? p.modelsFor(agent).filter((x) => p.settings.models.enabled.includes(x.id)) : [];
      const fallback = enabledForAgent.find((x) => x.id === `${agent}-default`)?.id || enabledForAgent[0]?.id || "";
      if (p.settings.delegate?.[agent]) p.settings.delegate[agent].model = fallback;
    }
  }
  tab.draft = catalogSnapshot(p.settings.models);
  p.saveSettings();
  new Notice(t("Models 已保存"));
  tab.display();
}
