// Agent Deck — settings tab: Recording, Journal, Summary Models & UI Maintenance.

import { resolveDataPaths } from "../../data-paths.js";
import { consolidateDataLayout, hasLegacyDataLayout, migrateDataDirectory } from "../../plugin/data-directory.js";
import { Notice } from "obsidian";
import {
  AGENTS, AGENT_ORDER, DEFAULTS, resolveRecordRules, journalPath, detectJournalFormat,
} from "../../constants.js";
import { changeLogDetail } from "../../core/log-detail.js";
import { JOURNAL_LAYOUT_DEFAULT, journalLayout, builtinJournalLayout, configuredJournalLayout } from "../../journal/layout.js";
import { archivePath } from "../../journal/archive.js";
import { defaultRecordViewMode } from "../../journal/ai-records.js";
import { t, currentLanguage } from "../../i18n.js";
import { detectJournalProviders, resolveJournalProvider, JOURNAL_PROVIDERS, API_PRESETS, testJournalModel } from "../../llm.js";
import { DEFAULT_CUSTOM_CONCLUSION_PROMPT, previewConclusion } from "../../journal/conclusion.js";
import { detectObsidianDailyTemplate } from "../../journal/policy.js";
import { worklogInstruction } from "../../journal/daily-worklog.js";
import { VaultNotePickerModal } from "../modals/vault-pickers.js";
import { isDesktopHost } from "../../host/host-bridge.js";
import { isSpiralInstalled } from "../../journal/spiral-compat.js";
import { renderGrokBotPicker, renderMusePicker, renderTrackingAgentCard, renderSourceScanCard } from "./record-agents.js";
export { renderGrokBotPicker, renderMusePicker, renderTrackingAgentCard };

const HOTKEY_MOD_SYMBOL = { control: "⌃", option: "⌥", shift: "⇧", command: "⌘", ctrl: "⌃", alt: "⌥", cmd: "⌘" };

function hotkeyDisplay(spec) {
  const parts = String(spec || DEFAULTS.menuBarHotkey).split("+").map((x) => x.trim()).filter(Boolean);
  return parts.map((p) => HOTKEY_MOD_SYMBOL[p.toLowerCase()] || p.toUpperCase()).join("");
}

function hotkeyKeyFromEvent(event) {
  const key = String(event.key || "");
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^F([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
  return null;
}

function hotkeySpecFromEvent(event, key) {
  const mods = [];
  if (event.ctrlKey) mods.push("control");
  if (event.altKey) mods.push("option");
  if (event.shiftKey) mods.push("shift");
  if (event.metaKey) mods.push("command");
  return [...mods, key].join("+");
}

function renderJournalArchiveCard(tab, body, s, p) {
  const jr = tab.card(body, t("日记与归档"), t("将会话记录写入今天的日记"));
  tab.row(jr, t("Agent Deck 数据目录"), t("填写库内相对路径。切换时迁移默认位置的文件，保留单独指定的路径和同名文件。"), (row) => {
    const input = tab.textInput(row, s.dataMigration?.to || resolveDataPaths(s).root, DEFAULTS.dataDir, () => {}, "ad-input--wide");
    input.readOnly = Boolean(s.dataMigration);
    const apply = tab.bigButton(row, s.dataMigration ? t("继续迁移") : t("切换并迁移"), async () => {
      if (apply.disabled || input.value === resolveDataPaths(s).root) return;
      apply.disabled = input.disabled = true;
      try {
        const { moved, conflicts } = await migrateDataDirectory(p, input.value);
        new Notice(t("数据目录已切换到 {dir}，迁移了 {n} 个文件", { dir: resolveDataPaths(s).root, n: moved }));
        if (conflicts.length) new Notice(t("以下文件与目标路径冲突，已保留在原处：{paths}", { paths: conflicts.join("、") }), 0);
        tab.display();
      } catch (e) {
        if (s.dataMigration) tab.display();
        new Notice(t("未能切换数据目录：{error}", { error: e.message }), 10000);
      } finally {
        apply.disabled = input.disabled = false;
      }
    }, "ad-btn--compact");
  });
  if (!s.dataMigration && hasLegacyDataLayout(tab.app, s)) {
    tab.row(jr, t("整理为精简 3 目录"), t("把旧版子目录合并为 归档/（已完成任务与对话）、记忆/ 与 流转/，保留独立路径和冲突文件。"), (row) => {
      const btn = tab.bigButton(row, t("一键整理"), async () => {
        btn.disabled = true;
        try {
          const { moved, conflicts } = await consolidateDataLayout(p);
          new Notice(t("目录已整理，迁移了 {n} 个文件", { n: moved }));
          if (conflicts.length) new Notice(t("以下文件与目标路径冲突，已保留在原处：{paths}", { paths: conflicts.join("、") }), 0);
          tab.display();
        } catch (e) {
          new Notice(t("未能切换数据目录：{error}", { error: e.message }), 10000);
        } finally {
          btn.disabled = false;
        }
      }, "ad-btn--compact");
    });
  }
  tab.rowToggle(jr, t("启用日记写入"), "", s.journalAutoWrite !== false, (v) => { s.journalAutoWrite = v; p.saveSettings(); });
  const det = detectJournalFormat(tab.app, s);
  tab.rowText(jr, t("日记目录"), t("当前：{folder}；今天：{path}", { folder: det.folder || t("库根目录"), source: det.folderSource, path: journalPath(tab.app, s) }), s.journalFolder || "", t("自动：{folder}", { folder: det.folder || t("库根目录") }), (v) => { s.journalFolder = v.trim(); p.saveSettings(); tab.display(); });
  tab.rowText(jr, t("日记文件名格式"), t("例如 YYYY-MM-DD；当前：{format}", { format: det.format, source: det.source }), s.journalFormat || "", t("自动：{format}", { format: det.format }), (v) => { s.journalFormat = v.trim(); p.saveSettings(); tab.display(); });
  const policy = typeof p.getJournalPolicy === "function" ? p.getJournalPolicy() : (s.journalPolicy || {});
  const hasSpiral = isSpiralInstalled(tab.app);
  const obsTpl = detectObsidianDailyTemplate(tab.app);
  tab.row(
    jr,
    t("今日日记创建方式"),
    hasSpiral
      ? t("与螺旋日程共用同一套设定；选「手动新建」时两款插件都会等你建好后再读写")
      : t("今日日记不存在时的处理方式；选「手动新建」时会等你建好后再写入"),
    (rr) => {
      const box = rr.createDiv({ cls: "ad-jpolicy-inline" });
      tab.segmented(
        box,
        [{ id: "auto", label: t("自动新建") }, { id: "manual", label: t("手动新建") }],
        policy.mode === "manual" ? "manual" : "auto",
        (v) => {
          if (typeof p.updateJournalPolicy === "function") {
            p.updateJournalPolicy({ mode: v, configured: true }).then(() => tab.display());
          } else {
            s.journalPolicy = { ...(s.journalPolicy || {}), mode: v, configured: true };
            p.saveSettings();
            tab.display();
          }
        },
      );
      if (typeof p.promptJournalPolicyIfNeeded === "function") {
        const wizardBtn = box.createEl("button", { cls: "ad-linkbtn", text: t("打开引导弹窗"), attr: { type: "button" } });
        wizardBtn.onclick = async () => {
          const res = await p.promptJournalPolicyIfNeeded({ caller: "settings", manualTrigger: true });
          if (res?.saved && res?.policy?.mode === "auto" && p.autoLog) {
            const day = p.autoLog.dayKey();
            if (!p.autoLog.journalFile(day)) {
              const created = await p.autoLog.createJournal(day);
              if (created) new Notice(t("已新建今日日记：{path}", { path: created.path }));
            }
          }
          tab.display();
        };
      }
    },
  );
  if (policy.mode !== "manual") {
    tab.rowSelect(
      jr,
      t("新建日记模板"),
      t("指定要套用的模板内容；支持 {{title}}、{{date}}、{{date:YYYY-MM-DD}}、{{time}} 和 {{ai}}"),
      [
        { id: "obsidian", label: obsTpl ? t("跟随 Obsidian 模板（{name}）", { name: obsTpl }) : t("跟随 Obsidian 模板（当前未配置）") },
        { id: "file", label: t("指定库内文件") },
        { id: "custom", label: t("手动输入模板") },
        { id: "none", label: t("空白日记") },
      ],
      policy.templateSource || "obsidian",
      (v) => {
        Promise.resolve(p.updateJournalPolicy?.({ templateSource: v, configured: true })).then(() => tab.display());
      },
    );
    if (policy.templateSource === "file") {
      tab.row(jr, t("模板文件路径"), t("选择库内 Markdown 文件作为新建日记的模板"), (rr) => {
        const row = rr.createDiv({ cls: "ad-jpolicy-filerow" });
        const inp = row.createEl("input", {
          cls: "ad-input",
          type: "text",
          value: policy.templatePath || "",
          attr: { placeholder: t("输入库内模板路径，如：Templates/Daily.md") },
        });
        inp.onchange = () => { p.updateJournalPolicy?.({ templatePath: inp.value.trim(), configured: true }); };
        const pick = row.createEl("button", { cls: "ad-btn", text: t("选择文件"), attr: { type: "button" } });
        pick.onclick = () => {
          new VaultNotePickerModal(tab.app, "", (file) => {
            Promise.resolve(p.updateJournalPolicy?.({ templatePath: file.path, configured: true })).then(() => tab.display());
          }, { placeholder: t("输入模板笔记路径或文件名…"), returnFile: true }).open();
        };
      });
    } else if (policy.templateSource === "custom") {
      tab.row(jr, t("模板内容"), t("输入模板正文（支持 {{title}}、{{date}}、{{date:YYYY-MM-DD}}、{{time}}、{{ai}}）"), (rr) => {
        const placeholderText = t("例如：用 YAML 属性头、## 今日计划 与 {{ai}} 占位标记自定义模板");
        const ta = rr.createEl("textarea", {
          cls: "ad-textarea ad-jpolicy-textarea",
          attr: { rows: "4", placeholder: placeholderText },
        });
        ta.value = policy.templateText || "";
        ta.onchange = () => { p.updateJournalPolicy?.({ templateText: ta.value, configured: true }); };
      });
    }
  }
  tab.rowSelect(
    jr,
    t("AI 自动记录区域位置"),
    t("决定首次自动写入或整理时，AI 区块插在日记的哪个位置"),
    [
      { id: "bottom", label: t("日记末尾（默认）") },
      { id: "top", label: t("日记开头（属性头下方）") },
      { id: "after-heading", label: t("指定标题下方") },
      { id: "placeholder", label: t("模板里的 {{ai}} 位置") },
    ],
    policy.aiPlacement || "bottom",
    (v) => { Promise.resolve(p.updateJournalPolicy?.({ aiPlacement: v, configured: true })).then(() => tab.display()); },
  );
  if (policy.aiPlacement === "after-heading") {
    tab.rowText(
      jr,
      t("目标标题名称"),
      t("输入模板中的标题（如 ## AI 记录），找不到时自动落到日记末尾"),
      policy.aiAnchorHeading || "",
      t("如：## AI 记录 或 今日工作"),
      (v) => { p.updateJournalPolicy?.({ aiAnchorHeading: v.trim(), configured: true }); },
    );
  }
  tab.rowToggle(jr, t("自动会话记录"), t("自动将活跃会话建项并记入今日日记"), s.autoLog === true, (v) => { s.autoLog = v; p.saveSettings(); });
  const autoLogDetails = jr.createEl("details", { cls: "ad-subdetails ad-autolog-picker" });
  autoLogDetails.dataset.section = "auto-log-agents";
  autoLogDetails.open = tab.subOpen["auto-log-agents"] ?? false;
  autoLogDetails.ontoggle = () => { if (autoLogDetails.isConnected) tab.subOpen["auto-log-agents"] = autoLogDetails.open; };
  const agOn = (s.autoLogAgents ||= {});
  const logAgents = AGENT_ORDER.filter((id) => p.agentEnabled(id));
  const enabledCount = () => logAgents.filter((id) => agOn[id] !== false).length;
  const countText = () => (logAgents.length ? t("已启用 {n} / {total}", { n: enabledCount(), total: logAgents.length }) : t("暂无已启用的 Harness"));
  const autoLogSum = autoLogDetails.createEl("summary", { cls: "ad-subdetails__head" });
  autoLogSum.createSpan({ cls: "ad-autolog-picker__title", text: t("记哪几个 Agent") });
  const countEl = autoLogSum.createSpan({ cls: "ad-autolog-picker__count", text: countText() });
  const toggleAllBtn = logAgents.length
    ? autoLogSum.createEl("button", {
      cls: "ad-linkbtn ad-autolog-picker__toggle",
      text: enabledCount() === logAgents.length ? t("全部关闭") : t("全部开启"),
      attr: { type: "button" },
    })
    : null;
  const autoLogBody = autoLogDetails.createDiv({ cls: "ad-subdetails__body" });
  autoLogBody.createDiv({ cls: "ad-row__desc ad-autolog-picker__desc", text: t("选择自动建项的 Agent") });
  const agBox = autoLogBody.createDiv({ cls: "ad-seg ad-seg--many" });
  const btns = [];
  const syncHeader = () => {
    const n = enabledCount();
    countEl.textContent = countText();
    if (toggleAllBtn) toggleAllBtn.textContent = n === logAgents.length ? t("全部关闭") : t("全部开启");
  };
  for (const id of logAgents) {
    const on = agOn[id] !== false;
    const b = agBox.createEl("button", { cls: "ad-seg__btn" + (on ? " is-on" : ""), text: AGENTS[id]?.short || id, attr: { "aria-pressed": String(on) } });
    b.onclick = () => {
      const nextOn = agOn[id] === false;
      agOn[id] = nextOn;
      b.classList.toggle("is-on", nextOn);
      b.setAttribute("aria-pressed", String(nextOn));
      syncHeader();
      p.saveSettings();
    };
    btns.push({ id, b });
  }
  if (toggleAllBtn) {
    toggleAllBtn.onclick = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const turnOn = enabledCount() < logAgents.length;
      for (const { id, b } of btns) {
        agOn[id] = turnOn;
        b.classList.toggle("is-on", turnOn);
        b.setAttribute("aria-pressed", String(turnOn));
      }
      syncHeader();
      p.saveSettings();
    };
  }
  if (!logAgents.length) agBox.createSpan({ cls: "ad-muted", text: t("暂无已启用的 Harness") });
  const rules = (s.recordRules = resolveRecordRules(s));
  tab.rowSegmented(jr, t("AI 记录显示方式"), t("控制笔记中默认展开的记录"), [
    { id: "collapsed", label: t("默认折叠") },
    { id: "expanded", label: t("默认展开") },
    { id: "latest5", label: t("最新五条") },
    { id: "latest3", label: t("最新三条") },
    { id: "latest1", label: t("最新一条") },
  ], s.aiRecordDisplay || DEFAULTS.aiRecordDisplay, (v) => { s.aiRecordDisplay = v; p.saveSettings(); p.refreshUI(); tab.display(); });
  tab.rowSegmented(jr, t("AI 记录默认视图"), t("控制顶层 AI 自动记录默认以哪种形式展示；单条记录仍可在行尾单独切换"), [
    { id: "table", label: t("表格") },
    { id: "outline", label: t("大纲") },
    { id: "cards", label: t("卡片") },
    { id: "timeline", label: t("时间线") },
  ], defaultRecordViewMode(s), (v) => {
    s.aiRecordDefaultView = v;
    p.saveSettings();
    p.refreshUI();
    p.app?.workspace?.iterateAllLeaves?.((leaf) => {
      if (leaf?.view?.getMode?.() === "preview") leaf.view.previewMode?.rerender?.(true);
    });
    tab.display();
  });
  tab.rowToggle(jr, t("关键词配色与图标"), t("Logseq 风格的关键词颜色与图标；同时开着 Logseq Style Tasks 时，请关掉它的「格式化任务关键词」"), s.keywordStyle !== false, (v) => { s.keywordStyle = v; p.saveSettings(); p.refreshUI(); tab.display(); });
  const jrBtns = jr.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(jrBtns, t("现在整理一次"), () => p.autoLog.logNow());

  const jrMore = tab.subDetails(jr, "recording-more", t("更多设置"));
  tab.row(jrMore, t("自动记录颗粒度"), t("选择记录的时机"), (rr) => {
    tab.segmented(rr, [{ id: "latest", label: t("最新进展") }, { id: "round", label: t("每轮记录") }, { id: "paused", label: t("停歇或归档") }], s.autoLogGranularity || DEFAULTS.autoLogGranularity, (v) => { s.autoLogGranularity = v; p.saveSettings(); tab.display(); });
  });
  const timingRow = tab.row(jrMore, t("会话计时方式"), "", (rr) => {
    tab.segmented(
      rr,
      [
        { id: "child", label: t("子块 ⏱（默认 · 与螺旋日程一致）") },
        { id: "inline", label: t("行首 HH:MM-HH:MM（传统）") },
      ],
      rules.showTimeRange ? "inline" : "child",
      (v) => { rules.showTimeRange = v === "inline"; p.saveSettings(); },
    );
  });
  const timingDesc = timingRow.querySelector(":scope > .ad-row__left");
  timingDesc.createDiv({ cls: "ad-row__desc", text: t("子块 ⏱：母块保留原样（预估时长、预约时段或间歇时间戳），子块 ⏱ 记实际用时，便于在螺旋日程中对照「预计 vs 实际」") });
  timingDesc.createDiv({ cls: "ad-row__desc", text: t("行首时段：按旧版在任务行首写入 HH:MM-HH:MM 起止时间段") });
  tab.rowToggle(jrMore, t("项目前缀加双链（[[项目]]）"), t("自动记录标题里的项目前缀写成 [[项目]] -> 任务名"), rules.projectWikiLink === true, (v) => { rules.projectWikiLink = v; p.saveSettings(); });
  tab.rowToggle(jrMore, t("整理完弹通知"), "", s.autoLogNotify !== false, (v) => { s.autoLogNotify = v; p.saveSettings(); });

  const tpl = tab.subDetails(jrMore, "template-archive", t("整理日志模板与归档"));
  tab.rowToggle(tpl, t("日志杂乱时提醒整理"), t("每新增 4 条记录提醒，每天最多 2 次"), s.organizeJournalSuggest !== false, (v) => { s.organizeJournalSuggest = v; p.saveSettings(); });
  tab.rowSelect(
    tpl,
    t("日记默认排序"),
    t("整理日记与自动记录时沿用的默认排序方式"),
    [
      { id: "status", label: t("默认排序（状态和对话轮数）") },
      { id: "newest", label: t("时间从新到旧") },
      { id: "oldest", label: t("时间从旧到新") },
    ],
    s.journalTaskOrder || "status",
    (val) => { s.journalTaskOrder = val; p.saveSettings(); },
  );
  tab.rowToggle(tpl, t("默认按项目分组"), t("整理日记与自动记录时自动按项目标题分组"), s.journalGroupByProject === true, (v) => { s.journalGroupByProject = v; p.saveSettings(); });
  tab.rowToggle(tpl, t("自动保持日记分区整齐"), t("AI 记录写入或完成时自动归位到正在做 / 还要做 / 已完成；你正在分区里编辑时不打扰"), s.journalAutoTidy !== false, (v) => { s.journalAutoTidy = v; p.saveSettings(); });
  tab.rowToggle(tpl, t("日记顶部显示排序与分组条"), t("在每日日记正文顶部显示排序、按项目分组及未登记项目快捷添加条"), s.journalTopSortControls !== false, (v) => {
    s.journalTopSortControls = v;
    p.saveSettings();
    p.refreshUI();
    p.app?.workspace?.iterateAllLeaves?.((leaf) => {
      if (leaf?.view?.getMode?.() === "preview") leaf.view.previewMode?.rerender?.(true);
    });
  });
  tab.rowSelect(
    tpl,
    t("整理模板"),
    t("设置笔记分区的标题和顺序"),
    [["auto", t("跟随界面（默认）")], ["zh", t("中文模板")], ["en", "English template"], ["custom", t("自定义模板")]].map(([id, label]) => ({ id, label })),
    s.journalLayout ? "custom" : s.journalLayoutLanguage || "auto",
    (val) => {
      if (val === "custom") s.journalLayout = builtinJournalLayout(s.journalLayoutLanguage === "auto" ? currentLanguage() : s.journalLayoutLanguage || currentLanguage());
      else { s.journalLayout = null; s.journalLayoutLanguage = val; }
      p.saveSettings(); tab.display();
    },
  );
  if (s.journalLayout) {
    s.journalLayout = configuredJournalLayout(s);
    const names = { active: t("正在做"), todo: t("还要做"), done: t("已完成") };
    tab.rowSelect(
      tpl,
      t("分区顺序"),
      "",
      [["active", "todo", "done"], ["active", "done", "todo"], ["todo", "active", "done"], ["todo", "done", "active"], ["done", "active", "todo"], ["done", "todo", "active"]].map((keys) => ({ id: keys.join(","), label: keys.map((key) => names[key]).join(" → ") })),
      s.journalLayout.order.join(","),
      (val) => { s.journalLayout = journalLayout({ ...s.journalLayout, order: val.split(",") }); p.saveSettings(); },
    );
    for (const key of JOURNAL_LAYOUT_DEFAULT.order) {
      const input = tab.rowText(tpl, t("{section}标题", { section: names[key] }), "", s.journalLayout.titles[key], names[key], (value) => {
        try { s.journalLayout = journalLayout({ ...s.journalLayout, titles: { ...s.journalLayout.titles, [key]: value } }); p.saveSettings(); }
        catch (error) { input.value = s.journalLayout.titles[key]; new Notice(error.message); }
      });
    }
  }
  tab.rowText(tpl, t("默认归档位置"), t("库内 Markdown 路径"), s.doneArchivePath, resolveDataPaths({ dataDir: s.dataDir }).doneArchive, (v) => { try { s.doneArchivePath = archivePath(v); p.saveSettings(); } catch (e) { new Notice(e.message); } }, "ad-input--wide");
  tab.bigButton(tpl.createDiv({ cls: "ad-btnrow" }), t("恢复默认整理模板"), () => { s.journalLayout = null; s.journalLayoutLanguage = "auto"; p.saveSettings(); tab.display(); });
}

function renderSummaryModelCard(tab, body, s, p) {
  const detected = detectJournalProviders({ cfg: s });
  const detectedNames = detected.available.map((x) => x.label).join("、");
  const modelSub = detected.available.length
    ? t("可单独指定用于总结的 Agent 或 API（不影响委派主力）· 已检测到：{list}", { list: detectedNames })
    : t("可单独指定用于总结的 Agent 或 API（不影响委派主力）· 未检测到已登录 CLI");
  const modelCard = tab.card(body, t("任务结论与总结模型"), modelSub);
  const curProvider = s.autoLogProvider || "auto";
  const resolved = resolveJournalProvider(s);
  const autoTarget = detected.providers.find((x) => x.id === detected.recommended);
  const providerOptions = tab.detectedProviderChoices(detected, {
    id: "auto",
    label: autoTarget?.available
      ? t("自动挑选本机 CLI（当前：{name}）", { name: autoTarget.label })
      : t("自动挑选本机 CLI"),
  });
  tab.rowSelect(modelCard, t("总结使用的 Agent / 来源"), t("单独为日志整理与结论总结指定本机已登录 CLI，或自填兼容 OpenAI 格式的 API"), providerOptions, curProvider, (v) => {
    s.autoLogProvider = v;
    s.autoLogModel = v === "auto" ? "" : (JOURNAL_PROVIDERS[v]?.defaultModel || "");
    s.roundPolishModel = "";
    s.autoLogPath = "";
    p.saveSettings();
    tab.display();
  });

  if (resolved === "api") {
    const matchedPreset = API_PRESETS.find((x) => x.url === (s.autoLogApiUrl || "").trim())?.id || "custom";
    tab.rowSelect(
      modelCard,
      t("API 预设"),
      t("快捷填入地址与默认模型"),
      [{ id: "custom", label: t("手动填写") }, ...API_PRESETS.map((x) => ({ id: x.id, label: x.id === "ollama" ? t("本地 Ollama") : x.label }))],
      matchedPreset,
      (id) => {
        const hit = API_PRESETS.find((x) => x.id === id);
        if (!hit) return;
        s.autoLogApiUrl = hit.url;
        s.autoLogModel = hit.model;
        p.saveSettings();
        tab.display();
      },
    );
  }
  tab.renderApiCredentialsAndEffort(modelCard, {
    showApi: resolved === "api",
    showEffort: resolved === "codex",
    urlLabel: "API Base URL",
    urlValue: s.autoLogApiUrl || "",
    onUrlChange: (v) => { s.autoLogApiUrl = v.trim(); p.saveSettings(); },
    keyLabel: "API Key",
    keyValue: s.autoLogApiKey || "",
    onKeyChange: (v) => { s.autoLogApiKey = v.trim(); p.saveSettings(); },
    effortLabel: t("整理与润色的推理强度"),
    effortValue: s.autoLogEffort || "low",
    onEffortChange: (v) => { s.autoLogEffort = v; p.saveSettings(); tab.display(); },
  });

  const spec = JOURNAL_PROVIDERS[resolved];
  tab.providerPresetRow(modelCard, {
    label: t("常用模型预设"),
    desc: t("点选可填入下方模型框"),
    resolved,
    emptyLabel: t("自定义输入"),
    value: s.autoLogModel || spec?.defaultModel || "",
    onChange: (m) => { if (m) { s.autoLogModel = m; p.saveSettings(); tab.display(); } },
    showAgyRefresh: true,
    agyPath: s.autoLogPath || s.delegate?.antigravity?.path || "",
  });

  const modelPlaceholder = resolved === "api" ? "deepseek-chat" : (spec?.defaultModel || t("留空用 CLI 默认模型"));
  tab.renderModelTestRow(modelCard, {
    label: t("整理用的模型"),
    desc: t("填写模型名或别名；留空使用当前方式默认模型"),
    value: s.autoLogModel || "",
    placeholder: modelPlaceholder,
    wide: resolved === "api",
    onChange: (v) => { s.autoLogModel = v.trim(); p.saveSettings(); },
    pendingText: t("正在测试整理模型连接…"),
    testFn: () => testJournalModel(s),
  });
  tab.rowToggle(modelCard, t("每轮结论让模型润色"), t("适用于简略和标准记录；关闭后直接按本地规则截取"), s.roundPolish !== false, (v) => { s.roundPolish = v; p.saveSettings(); });

  tab.rowSegmented(
    modelCard,
    t("自动日志详细程度"),
    t("简略：任务+结论合一段｜标准：问答各一句｜详细：保留摘录与步骤"),
    [{ id: "brief", label: t("简略（默认）") }, { id: "standard", label: t("标准") }, { id: "detailed", label: t("详细") }],
    s.autoLogDetail || "brief",
    (v) => { changeLogDetail(s, v); p.saveSettings(); tab.display(); },
  );

  const curStyle = s.conclusionStyle || DEFAULTS.conclusionStyle;
  tab.rowSegmented(
    modelCard,
    t("结论总结风格"),
    t("决定 AI 提炼任务结论时的表达方式；选「自定义」可完全接管提示词模板"),
    [
      { id: "balanced", label: t("精准完整") },
      { id: "concise", label: t("极简要点") },
      { id: "structured", label: t("结构化") },
      { id: "custom", label: t("自定义") },
    ],
    curStyle,
    (v) => { s.conclusionStyle = v; p.saveSettings(); tab.display(); },
  );

  let tplTa = null;
  if (curStyle === "custom") {
    const tplField = modelCard.createDiv({ cls: "ad-field" });
    tplField.createDiv({ cls: "ad-field__label", text: t("自定义总结提示词模板") });
    tplField.createDiv({ cls: "ad-field__desc", text: t("支持占位符 {{task}}、{{reply}}、{{codeMax}}、{{qaMax}}；不写占位符也会自动在末尾附上任务和回复。") });
    tplTa = tplField.createEl("textarea", { cls: "ad-textarea", attr: { rows: "6" } });
    tplTa.value = s.conclusionPromptTemplate || DEFAULT_CUSTOM_CONCLUSION_PROMPT;
    tplTa.onchange = () => {
      const val = tplTa.value.trim();
      s.conclusionPromptTemplate = val === DEFAULT_CUSTOM_CONCLUSION_PROMPT.trim() ? "" : val;
      p.saveSettings();
    };
  } else {
    tab.rowText(modelCard, t("结论总结补充要求"), t("可选，附加到整理与每轮润色提示词末尾（例如「先写改动文件再写验证结果」）；留空使用默认规则"), s.summaryPrompt || "", t("例如：先写核心结论，再写未验证项"), (v) => { s.summaryPrompt = v.trim(); p.saveSettings(); }, "ad-input--wide");
  }
  const previewRow = modelCard.createDiv({ cls: "ad-btnrow" });
  const previewOut = modelCard.createDiv({ cls: "ad-hint" });
  tab.bigButton(previewRow, t("用样例试跑总结"), async () => {
    previewOut.textContent = t("生成中…");
    try {
      const res = await previewConclusion(s);
      previewOut.textContent = res.result
        ? t("样例总结（{ms}ms · {kind}）：{result}", { ms: res.ms, kind: res.kind || "-", result: res.result })
        : t("样例总结（{ms}ms · {kind}）：未提取到有效结论（已回退本地规则）", { ms: res.ms, kind: res.kind || "-" });
    } catch (e) {
      previewOut.textContent = t("试跑失败：{error}", { error: e?.message || String(e) });
    }
  }, "ad-btn--soft");
  if (curStyle === "custom" && tplTa) {
    tab.bigButton(previewRow, t("恢复默认提示词"), () => {
      s.conclusionPromptTemplate = "";
      tplTa.value = DEFAULT_CUSTOM_CONCLUSION_PROMPT;
      p.saveSettings();
      new Notice(t("已恢复默认总结提示词"));
    }, "ad-btn--ghost");
  }
  const lastErr = p.autoLog?._err || p.journalSync?._lastPolishErr || "";
  if (lastErr) modelCard.createDiv({ cls: "ad-error-line", text: t("最近一次整理 / 润色失败（已回退本地规则）：{error}", { error: lastErr }) });

  const modelMore = tab.subDetails(modelCard, "model-more", t("更多设置"));
  tab.rowToggle(modelMore, t("累积后自动合并总结"), t("长任务达到阈值后自动合并多轮记录为一段总结"), !!s.autoLogMerge, (v) => { s.autoLogMerge = v; p.saveSettings(); tab.display(); });
  if (s.autoLogMerge) {
    tab.rowNumber(modelMore, t("累积多少条结论后合并"), t("至少 2 条"), s.autoLogMergeThreshold || 10, 2, 100, (v) => { s.autoLogMergeThreshold = Math.round(v); p.saveSettings(); });
  }
  tab.rowNumber(modelMore, t("整理间隔（分钟）"), t("至少 5 分钟"), s.autoLogEvery || 20, 5, 240, (v) => { s.autoLogEvery = v; p.saveSettings(); });
  tab.rowToggle(modelMore, t("主来源不可用时换备用"), t("撞限额、超时或起不来时换下一个来源，换不上再用会话标题记"), !!s.autoLogFailover, (v) => { s.autoLogFailover = v; p.saveSettings(); tab.display(); });
  if (s.autoLogFailover) {
    const backupOptions = [
      { id: "auto", label: t("自动挑下一个已登录 CLI（没有就用 API）") },
      ...detected.providers.map((x) => ({ id: x.id, label: `${x.label} ${x.available ? t("（已登录）") : x.found ? t("（未登录）") : t("（未安装）")}` })),
      { id: "api", label: t("自定义 API（OpenAI 兼容）") },
    ];
    tab.rowSelect(modelMore, t("备用来源"), "", backupOptions, s.autoLogBackupProvider || "auto", (v) => { s.autoLogBackupProvider = v; p.saveSettings(); tab.display(); });
  }
  if (resolved === "api" || (s.autoLogFailover && ["api", "auto", ""].includes(s.autoLogBackupProvider || "auto"))) {
    tab.rowToggle(modelMore, t("用 API 前先问我"), t("API 调用会产生费用；同意后 30 分钟内不再问"), s.autoLogApiConfirm !== false, (v) => { s.autoLogApiConfirm = v; p.saveSettings(); });
  }
}

function renderWorklogCard(tab, body, s, p) {
  const card = tab.card(body, t("工作日志"), t("生成日报 / 周报 / 月报的整理指令；留空使用内置提示词（跟随界面语言）"));
  const field = card.createDiv({ cls: "ad-field" });
  field.createDiv({ cls: "ad-field__label", text: t("工作日志提示词") });
  field.createDiv({ cls: "ad-field__desc", text: t("整段替换默认指令；工作记录由程序自动追加，修改后立即用于下一次生成") });
  const area = field.createEl("textarea", { cls: "ad-textarea", attr: { rows: "5", placeholder: worklogInstruction({}) } });
  area.value = s.worklogPrompt || "";
  area.onchange = () => { s.worklogPrompt = area.value.trim(); p.saveSettings(); };
  const row = card.createDiv({ cls: "ad-btnrow" });
  const reset = row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("重置为内置提示词") });
  reset.onclick = () => { s.worklogPrompt = ""; p.saveSettings(); tab.display(); };
}

function renderDisplayMaintCard(tab, body, s, p) {
  const ui = tab.card(body, t("展示与维护"), t("会话打开方式、面板、编辑器与菜单栏显示、缓存维护"));
  tab.rowSegmented(ui, t("终端会话打开方式"), "", [{ id: "terminal", label: t("终端") }, { id: "desktop", label: t("桌面版") }], s.cliOpen === "desktop" ? "desktop" : "terminal", (v) => { s.cliOpen = v; p.saveSettings(); tab.display(); });
  tab.rowToggle(ui, t("归档的会话不再列出"), "", s.hideArchived !== false, (v) => { s.hideArchived = v; p.saveSettings(); p.refreshUI(); });
  for (const [key, label, desc, fallback, rebuildTab] of [
    ["showEditorPills", t("任务行上的会话状态按钮"), "", true, false],
    ["lineProgress", t("显示任务行进度条与 token 块"), t("在 AI 任务行下方渲染 ASCII 进度条与 token 消耗"), true, true],
    ["lineProgressTokenIcons", t("显示进度条右侧的 token 图标"), t("在进度条右侧用实心 / 空心数据库图标可视化 token 消耗量；关闭后仅保留数字"), false, false],
    ["dragGrip", t("段落尾巴上的小箭头"), t("单击委派；双击或 ⌘ 单击选择 Agent"), true, false],
    ["showRibbonIcon", t("左侧栏图标"), "", true, false],
    ["openDashboardOnStartup", t("启动时打开面板"), "", false, false],
  ]) {
    if (key === "lineProgressTokenIcons" && s.lineProgress === false) continue;
    tab.rowToggle(ui, label, desc, s[key] === undefined ? fallback : s[key] !== false, (v) => {
      s[key] = v;
      p.saveSettings();
      p.applyUiSettings();
      if (rebuildTab) tab.display();
    });
  }

  const isMac = process.platform === "darwin" && !isDesktopHost(tab.app);
  tab.mbSwitch = null;
  if (isMac) {
    tab.mbSwitch = tab.rowToggle(ui, t("macOS 菜单栏"), "", s.showMenuBar !== false, (v) => { s.showMenuBar = v; p.saveSettings(); p.applyUiSettings(); });
    tab.row(ui, t("菜单栏快捷键"), t("点输入框后按组合键，需包含 ⌃、⌥ 或 ⌘"), (hkRight) => {
      const hkInput = hkRight.createEl("input", { cls: "ad-hotkey", attr: { type: "text", spellcheck: "false", tabindex: "0", "aria-label": t("菜单栏快捷键") } });
      hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      hkInput.addEventListener("focus", () => {
        hkInput.value = t("按下组合键…");
        hkInput.classList.add("is-capturing");
      });
      hkInput.addEventListener("blur", () => {
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
        hkInput.classList.remove("is-capturing");
      });
      hkInput.addEventListener("input", () => {
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      });
      hkInput.addEventListener("keydown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") { hkInput.blur(); return; }
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
        const key = hotkeyKeyFromEvent(event);
        if (!key) { hkInput.value = t("只支持 A–Z / 0–9 / F1–F12"); return; }
        if (!event.ctrlKey && !event.altKey && !event.metaKey) { hkInput.value = t("至少加 ⌃ / ⌥ / ⌘"); return; }
        s.menuBarHotkey = hotkeySpecFromEvent(event, key);
        p.saveSettings();
        p.menubar?.update(true);
        new Notice(t("菜单栏快捷键已保存，约 2 秒内生效"));
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
        hkInput.classList.remove("is-capturing");
        hkInput.blur();
      }, true);
      const hkReset = hkRight.createEl("button", { cls: "ad-btn", text: t("默认") });
      hkReset.onclick = () => {
        s.menuBarHotkey = DEFAULTS.menuBarHotkey;
        p.saveSettings();
        p.menubar?.update(true);
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      };
    });
  }

  const uiMore = tab.subDetails(ui, "display-more", t("更多设置"));
  if (isMac) {
    tab.rowSegmented(uiMore, t("菜单栏显示哪些 Agent"), "", [{ id: "primary-running", label: t("主力与在跑的") }, { id: "all", label: t("全部已启用") }], s.menuBarAgentScope || "primary-running", (v) => { s.menuBarAgentScope = v; p.saveSettings(); p.menubar?.update(true); tab.display(); });
  }
  if (isSpiralInstalled(tab.app)) {
    tab.rowToggle(uiMore, t("使用螺旋日程的进度显示"), "", s.yieldToNautilus !== false, (v) => { s.yieldToNautilus = v; p.saveSettings(); p.refreshUI(); });
    if (isMac) {
      tab.rowToggle(uiMore, t("关闭螺旋日程右下角的 Agent 汇总"), "", s.menuBarHideNautilus !== false, (v) => { s.menuBarHideNautilus = v; p.saveSettings(); if (v) p.hideNautilusAgentBar().catch(() => {}); else p.restoreNautilusAgentBar().catch(() => {}); });
    }
  }

  const btn = uiMore.createDiv({ cls: "ad-btnrow" });
  if (isMac) tab.bigButton(btn, t("重启菜单栏"), () => p.menubar?.restart());
  tab.bigButton(btn, t("重新计算全部历史"), () => p.rebuildUsage(), "mod-warning");
  tab.bigButton(btn, t("打开插件目录"), () => p.openPluginDir());
  const stats = uiMore.createDiv({ cls: "ad-statline" });
  const days = Object.keys(p.store.days).length;
  stats.createSpan({ text: t("{n} 天记录", { n: days }) });
  stats.createSpan({ cls: "ad-dot", text: "·" });
  stats.createSpan({ text: t("{n} 个会话索引", { n: p.usage.meta.size }) });
  stats.createSpan({ cls: "ad-dot", text: "·" });
  stats.createSpan({ text: t("{n} 个日志文件", { n: p.usage.files.size }) });
}

export function renderRecordTab(tab, body) {
  const p = tab.plugin;
  const s = p.settings;
  renderSourceScanCard(tab, body, s, p);
  renderJournalArchiveCard(tab, body, s, p);
  renderSummaryModelCard(tab, body, s, p);
  renderWorklogCard(tab, body, s, p);
  renderDisplayMaintCard(tab, body, s, p);
}
