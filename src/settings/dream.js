// Agent Deck — settings tab: Dreaming (Memory Hub, Consolidation, Recall & Sharing).

import { Notice } from "obsidian";
import { DEFAULTS } from "../constants.js";
import { notePath } from "../dream-entries.js";
import { companionInstalled, dreamModelConfig } from "../dream.js";
import { externalMemoryPath } from "../dream-sharing.js";
import { t } from "../i18n.js";
import { detectJournalProviders, resolveJournalProvider, JOURNAL_PROVIDERS, testJournalModel } from "../llm.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function renderDreamTab(tab, body) {
  const p = tab.plugin, s = p.settings.dream;

  // 1. 记忆库工作区快捷入口（不必去命令面板翻找）
  const hub = tab.card(body, t("记忆库工作区"), t("管理已沉淀的长期记忆、审阅待确认条目与巩固去重"));
  hub.addClass("ad-dream-hub");
  const hubSummary = hub.createDiv({ cls: "ad-muted" });
  const hubAlert = hub.createDiv({ cls: "ad-muted" });
  hubAlert.hidden = true;
  const hubBtns = hub.createDiv({ cls: "ad-btnrow" });
  if (p.dreaming.storeMode) {
    hubSummary.textContent = t("当前模式：一文一条记忆库（{dir}）· 正在读取统计…", { dir: p.dreaming.dir });
    Promise.all([p.dreaming.loadEntries(), p.dreaming.listArchivedPaths()]).then(([entries, archivedPaths]) => {
      if (!hubSummary.isConnected) return;
      const active = entries.filter((e) => e.state === "有效" && !e.private);
      const verified = active.filter((e) => e.verified).length;
      const pendingCount = active.length - verified;
      const conflicts = active.filter((e) => (e.conflictsWith || []).length > 0).length;
      const archived = archivedPaths.length;
      hubSummary.textContent = t("一文一条记忆库（{dir}）：共 {total} 条（有效 {active} · 已确认 {verified} · 待确认 {pending}）", {
        dir: p.dreaming.dir,
        total: entries.length,
        active: active.length,
        verified,
        pending: pendingCount,
      });
      const alertParts = [
        conflicts > 0 ? t("待裁决冲突 {n} 条", { n: conflicts }) : "",
        archived > 0 ? t("已归档 {n} 条", { n: archived }) : "",
      ].filter(Boolean);
      hubAlert.hidden = !alertParts.length;
      hubAlert.textContent = alertParts.join(t("；"));
    }).catch(() => {});
    tab.bigButton(hubBtns, t("打开记忆看板"), () => p.openMemoryBoard?.());
    tab.bigButton(hubBtns, t("打开记忆图谱"), () => p.openMemoryGraph?.());
    tab.bigButton(hubBtns, t("打开记忆.base"), () => p.openMemoryBase?.());
    tab.bigButton(hubBtns, t("逐条审阅"), () => p.reviewMemories?.());
    tab.bigButton(hubBtns, t("巩固去重"), () => p.consolidateMemories?.());
    tab.bigButton(hubBtns, t("导入记忆…"), () => p.openMemoryImport?.());
    const maint = tab.subDetails(hub, "dream-maint", t("图谱与库维护"));
    tab.rowSegmented(
      maint,
      t("关系图谱预设视角"),
      t("控制应用到 Obsidian 关系图谱的配色分组规则"),
      [
        { id: "kind", label: t("类型与核验") },
        { id: "trust", label: t("OKF 信任热力") },
      ],
      s.graphPreset === "trust" ? "trust" : "kind",
      (v) => { s.graphPreset = v; p.saveSettings(); tab.display(); },
    );
    const maintBtns = maint.createDiv({ cls: "ad-btnrow" });
    tab.bigButton(maintBtns, t("应用图谱预设"), () => p.applyMemoryGraphPreset?.(s.graphPreset));
    tab.bigButton(maintBtns, t("记忆体检"), () => p.auditMemory?.());
    tab.bigButton(maintBtns, t("补齐 OKF 元信息"), async () => { await p.backfillMemoryOkf?.(); tab.display(); });
    tab.bigButton(maintBtns, t("升级图谱边与短命名"), async () => { await p.backfillMemoryOkf?.({ renameShort: true }); tab.display(); });
    tab.bigButton(maintBtns, t("润色短命名（模型）"), async () => { await p.polishMemoryShortTitles?.(); tab.display(); });
    tab.bigButton(maintBtns, t("归档超期失效记忆"), async () => { await p.archiveDeprecatedMemories?.(); tab.display(); });
    tab.bigButton(maintBtns, t("编辑提取规则"), () => p.openMemoryRules?.());
  } else {
    hubSummary.textContent = t("当前模式：单文件长期记忆（{path}）。迁移到一文一条后可使用记忆看板、Base 表格、按条审阅与巩固去重。", { path: s.path || "Agent Deck/长期记忆.md" });
    tab.bigButton(hubBtns, t("迁移到一文一条记忆库（推荐）"), async () => {
      await p.migrateMemoryToFiles?.();
      tab.display();
    });
    tab.bigButton(hubBtns, t("导入记忆…"), () => p.openMemoryImport?.());
  }

  const card = tab.card(body, t("Dreaming · 长期记忆"), t("从近 14 天日志提炼记忆，保存到笔记"));
  tab.rowToggle(card, t("每天自动整理"), p.dreaming?.storeMode ? "" : t("请先运行「记忆：把长期记忆迁移到记忆库」"), Boolean(s.enabled), (v) => {
    if (v && !p.dreaming?.storeMode) return p.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
    s.enabled = v;
    p.saveSettings();
  });
  tab.rowToggle(card, t("派发时注入相关记忆"), t("按当前任务从长期记忆里挑出最多 5 条相关条目一起发给 Agent；词面不相关时不注入"), s.inject !== false, (v) => { s.inject = v; p.saveSettings(); });
  tab.rowSegmented(
    card,
    t("Dreaming 采集范围"),
    t("控制 Dreaming 只读取带 AI 自动记录的条目，还是读取全部日记与任务"),
    [
      { id: "all", label: t("全部日记与任务") },
      { id: "ai-records", label: t("仅 AI 自动记录条目") },
    ],
    s.scope === "ai-records" ? "ai-records" : "all",
    (v) => { s.scope = v; p.saveSettings(); tab.display(); },
  );

  const detected = detectJournalProviders({ cfg: p.settings });
  const baseCfg = p.settings;
  const baseProvider = resolveJournalProvider(baseCfg);
  const baseModel = baseCfg.autoLogModel || JOURNAL_PROVIDERS[baseProvider]?.defaultModel || "";
  const curDreamProvider = String(s.provider || "").trim();
  const effectiveCfg = dreamModelConfig(baseCfg);
  const effectiveProvider = resolveJournalProvider(effectiveCfg);
  const effectiveSpec = JOURNAL_PROVIDERS[effectiveProvider];
  const dreamChoices = tab.detectedProviderChoices(detected, {
    id: "",
    label: t("跟随 AI 自动记录（当前：{name}）", {
      name: baseModel ? `${JOURNAL_PROVIDERS[baseProvider]?.label || baseProvider} / ${baseModel}` : (JOURNAL_PROVIDERS[baseProvider]?.label || baseProvider),
    }),
  });
  tab.rowSelect(
    card,
    t("Dreaming 模型来源"),
    t("默认跟随「AI 自动记录」使用的 CLI 与模型，也可单独切换"),
    dreamChoices,
    curDreamProvider,
    (v) => {
      s.provider = v;
      s.model = v ? (JOURNAL_PROVIDERS[v]?.defaultModel || "") : "";
      p.saveSettings();
      tab.display();
    },
  );

  tab.providerPresetRow(card, {
    label: t("Dreaming 模型预设"),
    desc: t("点选可单独指定 Dreaming 使用的模型"),
    resolved: effectiveProvider,
    emptyLabel: curDreamProvider ? t("自定义输入") : t("跟随 AI 自动记录"),
    value: s.model || "",
    onChange: (m) => { s.model = m; p.saveSettings(); tab.display(); },
  });

  const dreamModelPlaceholder = !curDreamProvider
    ? (baseModel ? t("跟随：{model}", { model: baseModel }) : (effectiveSpec?.defaultModel || t("跟随 AI 自动记录")))
    : (effectiveProvider === "api" ? "deepseek-chat" : (effectiveSpec?.defaultModel || t("留空用 CLI 默认模型")));
  tab.renderModelTestRow(card, {
    label: t("Dreaming 模型"),
    desc: t("留空跟随 AI 自动记录；填写可单独覆盖模型"),
    value: s.model || "",
    placeholder: dreamModelPlaceholder,
    wide: effectiveProvider === "api",
    onChange: (v) => { s.model = v.trim(); p.saveSettings(); },
    pendingText: t("正在测试 Dreaming 模型连接…"),
    testFn: () => testJournalModel(dreamModelConfig(p.settings)),
  });

  const actions = card.createDiv({ cls: "ad-btnrow" });
  const run = tab.bigButton(actions, t("现在 Dream 一次"), async () => {
    const task = p.dreaming.run(true, { drain: true }); update();
    try { await task; } finally { update(); }
  });
  const progress = card.createDiv({ cls: "ad-dream-progress", attr: { role: "status", "aria-live": "polite" } });
  const phase = progress.createDiv();
  const elapsed = progress.createDiv({ cls: "ad-muted" });
  const meter = progress.createEl("progress", { attr: { "aria-label": t("Dream 整理进度") } });
  card.createDiv({ cls: "ad-muted", text: t("可直接编辑长期记忆笔记") });
  const summary = card.createDiv({ cls: "ad-muted" });

  const dreamMore = tab.subDetails(card, "dream-more", t("更多设置"));
  tab.renderApiCredentialsAndEffort(dreamMore, {
    showApi: curDreamProvider === "api",
    showEffort: curDreamProvider === "codex",
    urlLabel: "Dreaming API Base URL",
    urlValue: s.apiUrl || "",
    onUrlChange: (v) => { s.apiUrl = v.trim(); p.saveSettings(); },
    keyLabel: "Dreaming API Key",
    keyValue: s.apiKey || "",
    onKeyChange: (v) => { s.apiKey = v.trim(); p.saveSettings(); },
    effortLabel: t("Dreaming 推理强度"),
    effortValue: s.effort || p.settings.autoLogEffort || "low",
    onEffortChange: (v) => { s.effort = v; p.saveSettings(); tab.display(); },
  });
  tab.rowToggle(dreamMore, t("Dream 后自动给来源行补块号（^mem-*）"), t("为新提炼记忆的来源笔记自动追加 ^mem-* 硬锚点，防止日后行号漂移"), s.autoAnchor !== false, (v) => { s.autoAnchor = v; p.saveSettings(); });
  tab.rowText(dreamMore, t("记忆库目录"), t("库内相对路径；修改后对新写入与读取生效，不会自动搬移旧文件"), s.dir || DEFAULTS.dream.dir, DEFAULTS.dream.dir, (v) => {
    const clean = v.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean || clean.split("/").includes("..")) { new Notice(t("记忆库目录必须是库内相对路径")); return; }
    s.dir = clean;
    p.saveSettings();
  }, "ad-input--wide");
  tab.rowToggle(dreamMore, t("巩固时自动归档超期失效记忆"), t("睡眠巩固后将超出保留天数且已拒绝或已被替代的记忆移入 archive/"), s.autoArchive !== false, (v) => { s.autoArchive = v; p.saveSettings(); });
  tab.rowNumber(dreamMore, t("失效记忆归档天数"), t("已拒绝或已被替代的记忆超过多少天后移入 archive/（0 = 立即归档）"), s.archiveAfterDays ?? 30, 0, 365, (v) => { s.archiveAfterDays = v; p.saveSettings(); });
  tab.rowText(dreamMore, t("长期记忆笔记"), t("库内 Markdown 路径"), s.path, "Agent Deck/长期记忆.md", (v) => { try { s.path = notePath(v); p.saveSettings(); } catch (e) { new Notice(e.message); } }, "ad-input--wide");
  if (companionInstalled(p.app)) {
    tab.rowToggle(dreamMore, t("同步到 Telegram Companion 陪伴档案"), t("同步有效记忆，最多 6000 字"), s.syncProfile, (v) => { s.syncProfile = v; p.saveSettings(); });
  }
  tab.bigButton(dreamMore.createDiv({ cls: "ad-btnrow" }), t("导出长期记忆 Markdown 副本"), () => p.dreaming.exportMemory());

  // 2. 召回效果测试（0 Token 本地调试派发注入命中率）
  const recallDetails = tab.subDetails(card, "dream-recall", t("召回效果测试（本地 0 Token 调试）"));
  const recallWrap = recallDetails.createDiv({ cls: "ad-dream-recall" });
  const recallInput = recallWrap.createEl("input", {
    cls: "ad-input ad-input--wide",
    attr: { type: "text", placeholder: t("输入模拟任务句，例如：排查 Windows 路径断言失败 / 优化 RAG 拒答门槛") },
  });
  const recallRow = recallWrap.createDiv({ cls: "ad-dream-recall__row" });
  const codeLabel = recallRow.createEl("label", { cls: "ad-mem-create__verify" });
  const codeCb = codeLabel.createEl("input", { type: "checkbox" });
  codeLabel.createSpan({ text: t("模拟代码项目（过滤个人生活事实）") });
  const projInput = recallRow.createEl("input", { cls: "ad-input", attr: { type: "text", placeholder: t("可选项目名，如 agent-deck") } });
  const recallBtn = recallRow.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("测试召回") });
  const recallOut = recallWrap.createDiv({ cls: "ad-dream-recall__list" });
  const runRecall = async () => {
    const q = recallInput.value.trim();
    recallOut.empty();
    if (!q) {
      recallOut.createDiv({ cls: "ad-muted", text: t("请先输入一句任务描述") });
      return;
    }
    const refs = [...q.matchAll(/\[\[([^\]]+)\]\]/g)]
      .map((m) => String(m[1] || "").split("|")[0].split("#")[0].trim())
      .filter(Boolean);
    const hits = await p.dreaming.previewContext(q, {
      projectName: projInput.value.trim(),
      isCodeProject: codeCb.checked,
      refs,
    });
    if (!hits.length) {
      recallOut.createDiv({ cls: "ad-muted", text: t("未命中相关记忆（0 注入）") });
      return;
    }
    for (const h of hits) {
      const e = h.entry || h;
      const item = recallOut.createDiv({ cls: "ad-dream-recall__item" });
      item.createDiv({ text: `[${e.type || e.kind}${e.verified ? " ✓" : ""}]${e.project ? ` [${e.project}]` : ""} ${e.text}` });
      item.createDiv({ cls: "ad-muted", text: t("命中：{why}", { why: (h.why || []).join("、") }) });
    }
  };
  recallBtn.addEventListener("click", runRecall);
  recallInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runRecall(); } });

  const c = s.share, sharing = p.dreaming.sharing;
  const shared = tab.card(body, t("与其他 Agent 共享记忆"), t("将记忆导出到固定文件，供其他 Agent 读取"));
  tab.rowToggle(shared, t("自动同步共享记忆"), t("Dream 完成后同步，并按下方间隔定期同步"), c.enabled, (v) => { c.enabled = v; p.saveSettings(); });
  tab.rowText(shared, t("共享文件路径"), t("绝对路径，支持 ~/"), c.path, "/Users/me/shared-agent-memory/memory.md", (v) => { try { c.path = v.trim() ? externalMemoryPath(v) : ""; p.saveSettings(); } catch (e) { new Notice(e.message); } }, "ad-input--wide");
  const syncNow = tab.bigButton(shared.createDiv({ cls: "ad-btnrow" }), t("立即同步共享记忆"), async () => {
    const task = sharing.sync(); update();
    try { await task; } finally { update(); }
  });
  const memCtx = resolveKernelContext(p).memory;
  const pubRow = shared.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(pubRow, t("预览并发布共享记忆"), () => memCtx.previewPublishSharedMemory?.(), "ad-btn--compact");
  tab.bigButton(pubRow, t("导出可移植目录…"), () => memCtx.exportSharedMemoryDirectory?.(), "ad-btn--compact");
  tab.bigButton(pubRow, t("复制只读共享 MCP 配置"), () => memCtx.copyMcpConfig?.("json", { allowWrite: false, scope: "shared" }), "ad-btn--compact");
  const sharedStatus = shared.createDiv({ cls: "ad-muted", attr: { role: "status", "aria-live": "polite" } });
  const shareMore = tab.subDetails(shared, "share-more", t("更多设置"));
  tab.rowText(shareMore, t("发布筛选受众（可选）"), t("仅作发布筛选，不是访问控制；留空发布全部已共享条目"), c.audience || "", "codex", (v) => { c.audience = v.trim(); p.saveSettings(); }, "ad-input--wide");
  tab.rowText(shareMore, t("附带导出的规范笔记（可选）"), t("库内相对路径，逗号分隔；导出时一起改写为可移植链接"), c.extraNotes || "", "Projects/Demo/规范.md", (v) => { c.extraNotes = v.trim(); p.saveSettings(); }, "ad-input--wide");
  tab.rowNumber(shareMore, t("定期同步间隔（小时）"), t("1–168 小时"), c.intervalHours, 1, 168, (v) => { c.intervalHours = v; p.saveSettings(); });
  tab.rowToggle(shareMore, t("同步后提交并推送 Git"), t("共享文件需位于 Git 仓库中；推送到 origin 当前分支"), c.gitPush, (v) => { c.gitPush = v; p.saveSettings(); });
  const update = () => {
    const d = p.dreaming, state = d.progress;
    run.disabled = d.busy;
    run.textContent = d.busy ? t("Dream 整理中…") : t("现在 Dream 一次");
    progress.hidden = state.phase === "idle";
    progress.setAttribute("aria-busy", String(d.busy));
    const steps = { collect: 1, model: 2, write: 3, sync: 4 };
    phase.textContent = `${steps[state.phase] ? t("第 {step}/4 步 · ", { step: steps[state.phase] }) : ""}${state.message}`;
    elapsed.textContent = state.startedAt ? t("耗时 {n} 秒", { n: Math.max(0, Math.floor(((state.endedAt || Date.now()) - state.startedAt) / 1000)) }) : "";
    const dropStr = s.coverage?.dropped ? t("（忽略未过核验 {n} 条）", { n: s.coverage.dropped }) : "";
    const consParts = s.lastConsolidate?.at
      ? [
        t("上次巩固：合并 {m} 组 / 淘汰 {d} 条", { m: s.lastConsolidate.merged || 0, d: s.lastConsolidate.deprecated || 0 }),
        s.lastConsolidate.conflicts?.length ? t("冲突 {n} 组", { n: s.lastConsolidate.conflicts.length }) : "",
        s.lastConsolidate.archived ? t("归档 {n} 条", { n: s.lastConsolidate.archived }) : "",
      ].filter(Boolean)
      : [];
    const consStr = consParts.join(t("；"));
    summary.textContent = [
      s.coverage ? t("上次采集 {files} 篇；已处理 {done}/{total} 块，待处理 {pending} 块", { files: s.coverage.files, done: s.coverage.processed, total: s.coverage.total, pending: s.coverage.pending }) + dropStr : "",
      s.lastRun ? t("上次完成：{time}", { time: new Date(s.lastRun).toLocaleString() }) : "",
      consStr,
      s.lastError ? t("上次未完成：{error}", { error: s.lastError }) : "",
    ].filter(Boolean).join(t("；"));
    meter.hidden = !d.busy;
    syncNow.disabled = sharing.busy || d.busy;
    syncNow.textContent = sharing.busy ? t("共享同步中…") : t("立即同步共享记忆");
    sharedStatus.textContent = [sharing.status || (c.lastError ? t("上次共享失败：{error}", { error: c.lastError }) : ""), c.lastSuccess ? t("上次同步成功：{time}", { time: new Date(c.lastSuccess).toLocaleString() }) : t("尚未同步")].filter(Boolean).join(t("；"));
  };
  update();
  tab._dreamTimer = tab._timers.setInterval(update, 1000);
}
