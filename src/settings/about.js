// Agent Deck — settings tab: About, Language, Architecture Diagram, Common Operations & Support.

import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, AGENT_ORDER } from "../constants.js";
import { agentIcon } from "../icons.js";
import { hostManagesPluginUpdates, writeClipboard, isDesktopHost } from "../host-bridge.js";
import { t, currentLanguage, listCustomLocales } from "../i18n.js";
import { getAvailableUpdate } from "../update-check.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function aboutArchitectureMermaid(lang) {
  if (lang === "en") {
    return [
      "```mermaid",
      "flowchart LR",
      '  subgraph NOTE["Obsidian / Outline Journal"]',
      "    direction TB",
      '    Task["Task Line · In-Place Board · Mirror\\nGrip · Drag Nest · @agent · Reply"]',
      '    Views["Four Record Views & Reading\\nOutline · Table · Cards · Timeline · Export"]',
      "  end",
      '  subgraph HARNESS["Harness Context & Policy"]',
      "    direction TB",
      '    Ctx["Entry Map & Privacy Gate\\nAncestors · Wikilink TOC · Skills · Excluded"]',
      '    Snap["Draft · Payload Snapshot & Guardrails\\nStable-First Prefix · Progress · Allowlist"]',
      "  end",
      '  subgraph AGENTS["22 Built-in + Custom ACP Agents"]',
      "    direction TB",
      '    Run["Runners & Terminals\\nagy · ACP · CLI · Desktop · 11 Terminals"]',
      '    Logs["Local Logs & Hooks (Read-Only)\\nJSONL · node:sqlite · LevelDB"]',
      "  end",
      '  subgraph DECK["Control, Cross-Host & Sync"]',
      "    direction TB",
      '    Panel["Sidebar · macOS Bar · Reply Inbox\\nclientBridge · plugin.api · Native Titles"]',
      '    Sync["Conclusion Layer & Journal Sync\\nDedupe · Code/QA Summary · Policy Modal"]',
      "  end",
      '  subgraph MEMORY["Review, Dreaming & Context Core"]',
      "    direction TB",
      '    Insight["Dashboard · Audit & Dreaming\\nBoard · Memory Graph · Proposed Review"]',
      '    Core["Pure Node Context Core\\nCLI · stdio MCP · FTS5 + CJK · 9 Clients"]',
      "  end",
      '  Task -->|"Delegate"| Ctx',
      '  Ctx -->|"Assemble"| Snap',
      '  Snap -->|"Launch / Resume"| Run',
      '  Run -->|"Transcripts & Events"| Logs',
      '  Logs -->|"Incremental Scan"| Panel',
      '  Panel <-->|"Drag Bind / Jump"| Task',
      '  Logs -->|"00:00 Split & Clean"| Sync',
      '  Sync -->|"Write Back"| Views',
      '  Logs -->|"Usage & Audit"| Insight',
      '  Views -->|"Journal Evidence"| Insight',
      '  Insight -.->|"Confirmed Memory & Policy"| Ctx',
      '  Insight <-->|"Store & Confirm"| Core',
      '  Core -.->|"On-Demand vault/memory"| Run',
      "```",
    ].join("\n");
  }
  if (lang === "zh-TW") {
    return [
      "```mermaid",
      "flowchart LR",
      '  subgraph NOTE["Obsidian / Outline Journal 正本"]',
      "    direction TB",
      '    Task["任務行 · 原地分形看板 · 鏡像塊\\n把手 · 拖拽掛子塊 · @agent · 問答"]',
      '    Views["同源四視圖與閱讀預覽\\n大綱 · 表格 · 卡片 · 時間線 · 匯出"]',
      "  end",
      '  subgraph HARNESS["Harness 上下文與安全護欄"]',
      "    direction TB",
      '    Ctx["入口地圖與隱私閘門\\n母項鏈 · 雙鏈 TOC · 技能卡 · 排除目錄"]',
      '    Snap["派發草稿 · 載荷快照與策略\\n前穩後動 · 進度承接 · 權限白名單"]',
      "  end",
      '  subgraph AGENTS["22 家內建 + 自訂 ACP Agent"]',
      "    direction TB",
      '    Run["執行端與終端矩陣\\nagy CLI · ACP · 桌面版 · 11 家終端"]',
      '    Logs["本機唯讀日誌與 Hooks\\nJSONL · node:sqlite · LevelDB"]',
      "  end",
      '  subgraph DECK["總控、跨端橋接與日誌回寫"]',
      "    direction TB",
      '    Panel["側欄 · macOS 選單欄 · 回覆信箱\\nclientBridge · plugin.api · 原生標題"]',
      '    Sync["獨立結論層與日誌同步\\n聚合去重 · 編碼/問答總結 · 缺日誌引導"]',
      "  end",
      '  subgraph MEMORY["回顧、Dream 記憶與 Context Core"]',
      "    direction TB",
      '    Insight["協作回顧 · 安全稽核與 Dreaming\\n記憶看板 · 記憶圖譜 · 待審確認閉環"]',
      '    Core["純 Node Context Core\\nCLI · stdio MCP · FTS5 + 二元中文 · 9 端接入"]',
      "  end",
      '  Task -->|"委派任務"| Ctx',
      '  Ctx -->|"裝配快照"| Snap',
      '  Snap -->|"啟動 / 續聊"| Run',
      '  Run -->|"寫入對話與事件"| Logs',
      '  Logs -->|"唯讀增量掃描"| Panel',
      '  Panel <-->|"拖放綁定 / 跳轉"| Task',
      '  Logs -->|"分界切割與淨化"| Sync',
      '  Sync -->|"寫回原任務塊"| Views',
      '  Logs -->|"用量與安全回放"| Insight',
      '  Views -->|"日誌證據歸屬"| Insight',
      '  Insight -.->|"已確認記憶與護欄"| Ctx',
      '  Insight <-->|"記憶庫與提案確認"| Core',
      '  Core -.->|"按需擷取 vault/memory"| Run',
      "```",
    ].join("\n");
  }
  return [
    "```mermaid",
    "flowchart LR",
    '  subgraph NOTE["Obsidian / Outline Journal 正本"]',
    "    direction TB",
    '    Task["任务行 · 原地分形看板 · 镜像块\\n把手 · 拖拽挂子块 · @agent · 问答"]',
    '    Views["同源四视图与阅读预览\\n大纲 · 表格 · 卡片 · 时间线 · 导出"]',
    "  end",
    '  subgraph HARNESS["Harness 上下文与安全护栏"]',
    "    direction TB",
    '    Ctx["入口地图与隐私闸门\\n母项链 · 双链 TOC · 技能卡 · 排除目录"]',
    '    Snap["派发草稿 · 载荷快照与策略\\n前稳后动 · 进度承接 · 权限白名单"]',
    "  end",
    '  subgraph AGENTS["22 家内置 + 自定义 ACP Agent"]',
    "    direction TB",
    '    Run["执行端与终端矩阵\\nagy CLI · ACP · 桌面版 · 11 家终端"]',
    '    Logs["本机只读日志与 Hooks\\nJSONL · node:sqlite · LevelDB"]',
    "  end",
    '  subgraph DECK["总控、跨端桥接与日记回写"]',
    "    direction TB",
    '    Panel["侧栏 · macOS 菜单栏 · 回复信箱\\nclientBridge · plugin.api · 原生标题"]',
    '    Sync["独立结论层与日记同步\\n聚合去重 · 编码/问答总结 · 缺日记引导"]',
    "  end",
    '  subgraph MEMORY["回顾、Dream 记忆与 Context Core"]',
    "    direction TB",
    '    Insight["协作回顾 · 安全审计与 Dreaming\\n记忆看板 · 记忆图谱 · 待审确认闭环"]',
    '    Core["纯 Node Context Core\\nCLI · stdio MCP · FTS5 + 二元中文 · 9 端接入"]',
    "  end",
    '  Task -->|"委派任务"| Ctx',
    '  Ctx -->|"装配快照"| Snap',
    '  Snap -->|"启动 / 续聊"| Run',
    '  Run -->|"写入对话与事件"| Logs',
    '  Logs -->|"只读增量扫描"| Panel',
    '  Panel <-->|"拖放绑定 / 跳转"| Task',
    '  Logs -->|"分界切割与净化"| Sync',
    '  Sync -->|"写回原任务块"| Views',
    '  Logs -->|"用量与安全回放"| Insight',
    '  Views -->|"日记证据归属"| Insight',
    '  Insight -.->|"已确认记忆与护栏"| Ctx',
    '  Insight <-->|"记忆库与提案确认"| Core',
    '  Core -.->|"按需调取 vault/memory"| Run',
    "```",
  ].join("\n");
}

export function renderAboutDiagram(tab, el) {
  const md = aboutArchitectureMermaid(currentLanguage());
  const Comp = obsidianNs.Component;
  const Renderer = obsidianNs.MarkdownRenderer;
  if (Renderer?.render && Comp) {
    tab._aboutComp?.unload?.();
    tab._aboutComp = new Comp();
    tab._aboutComp.load();
    Renderer.render(resolveKernelContext(tab.plugin).host.app, md, el, "", tab._aboutComp).catch(() => {
      el.empty();
      el.createEl("pre", { cls: "ad-about-diagram__raw", text: md.replace(/^```mermaid\n|\n```$/g, "") });
    });
    return;
  }
  el.createEl("pre", { cls: "ad-about-diagram__raw", text: md.replace(/^```mermaid\n|\n```$/g, "") });
}

export function renderAboutTab(tab, body) {
  const p = tab.plugin;
  const c = tab.card(body, t("版本与支持"));
  const meta = c.createDiv({ cls: "ad-about-meta" });
  meta.createDiv({ text: t("版本 {version} · AGPL-3.0 License", { version: p.manifest.version }) });
  meta.createDiv({ text: t("欢迎在 GitHub Issues 反馈 bug，或在 Roadmap 提交建议并为你期待的方向投票。") });
  const standaloneUpdates = !hostManagesPluginUpdates(p.app);
  const availableUpdate = standaloneUpdates ? getAvailableUpdate(p.manifest?.version, p.settings, { includeSkipped: true }) : null;
  if (availableUpdate) {
    const updBanner = c.createDiv({ cls: "ad-about-update" });
    const updText = updBanner.createDiv({ cls: "ad-about-update__text" });
    updText.createSpan({
      text: t("已有新版本 v{latest}（当前 v{current}）", {
        latest: availableUpdate.latestVersion,
        current: availableUpdate.currentVersion,
      }),
    });
    if (availableUpdate.skipped) {
      updText.createSpan({ cls: "ad-about-update__badge", text: t("已跳过提醒") });
    }
    const updActs = updBanner.createDiv({ cls: "ad-about-update__actions" });
    tab.bigButton(updActs, t("去更新"), () => p.openExternal(availableUpdate.url), "ad-btn--cta");
    if (!isDesktopHost(p.app) && p.app?.setting?.openTabById) {
      tab.bigButton(updActs, t("社区插件页"), () => {
        p.app.setting.open?.();
        p.app.setting.openTabById("community-plugins");
      });
    }
    if (!availableUpdate.skipped) {
      tab.bigButton(updActs, t("跳过此版"), () => {
        p.settings.updateSkippedVersion = availableUpdate.latestVersion;
        p.saveSettings?.()?.catch?.(() => {});
        p.refreshUI?.();
        tab.display();
      });
    }
  }
  if (standaloneUpdates) {
    tab.rowToggle(c, t("自动检查新版本"), t("启动时与持续运行期间每天最多检查一次 GitHub Releases，有新版时提醒并在面板与关于页保留入口"), p.settings.updateCheck !== false, (v) => { p.settings.updateCheck = v; p.saveSettings(); });
  }
  const btns = c.createDiv({ cls: "ad-btnrow" });
  if (standaloneUpdates) {
    const checkBtn = tab.bigButton(btns, t("检查更新"), async () => {
      if (checkBtn.disabled) return;
      checkBtn.disabled = true;
      try { await p.checkForUpdates({ manual: true }); }
      finally {
        checkBtn.disabled = false;
        if (c.isConnected !== false) tab.display();
      }
    });
  }
  tab.bigButton(btns, t("查看 Wiki 文档"), () => p.openExternal(t("https://github.com/MatsuriMW/obsidian-agent-deck/wiki")));
  tab.bigButton(btns, t("打开 GitHub 仓库"), () => p.openExternal("https://github.com/MatsuriMW/obsidian-agent-deck"));
  tab.bigButton(btns, t("反馈 Issue"), () => p.openExternal("https://github.com/MatsuriMW/obsidian-agent-deck/issues"));
  tab.bigButton(btns, t("查看 Roadmap"), () => p.openExternal("https://matsuri.site/portfolio/journal-workflow/#wishlist"));
  tab.bigButton(btns, t("复制调试信息"), async () => {
    const text = JSON.stringify({ version: p.manifest.version, settings: p.settings, files: p.usage.files.size, sessions: p.usage.meta.size, errors: p.usage.errors }, null, 2);
    writeClipboard(text, { app: p.app });
    new Notice(t("调试信息已复制"));
  });

  const intro = tab.card(body, "Agent Deck", t("在 Obsidian 里追踪会话、委派任务、保存 AI 工作记录。"));
  intro.addClass("ad-about-intro");
  const agents = intro.createDiv({ cls: "ad-about-agents" });
  for (const id of AGENT_ORDER) {
    const agent = agents.createDiv({ cls: "ad-about-agent" });
    agentIcon(agent.createSpan({ cls: "ad-glyph" }), id);
    agent.createSpan({ text: AGENTS[id].name });
  }
  const langCard = tab.card(
    body,
    t("界面语言"),
    t("选择插件界面语言并持久保存在设置中，更新插件不会重置。也可以把翻译好的 JSON 语言包放到 Vault 的 Agent Deck/locales/ 目录（如 zh-TW.json、ja.json）。"),
  );
  const customPacks = listCustomLocales().filter((pack) => pack.id !== "zh-TW");
  const langChoices = [
    { id: "auto", label: t("跟随 Obsidian") },
    { id: "zh", label: "简体中文" },
    { id: "zh-TW", label: "繁體中文" },
    { id: "en", label: "English" },
    ...customPacks.map((pack) => ({
      id: pack.id,
      label: pack.name === pack.id ? pack.id : `${pack.name} (${pack.id})`,
    })),
  ];
  const selectedLang = p.settings.uiLanguage || "auto";
  if (!langChoices.some((item) => item.id === selectedLang)) {
    langChoices.push({ id: selectedLang, label: t("{id}（未找到语言包）", { id: selectedLang }) });
  }
  tab.rowSelect(
    langCard,
    t("当前界面语言"),
    customPacks.length
      ? t("已载入 {count} 个自定义语言包", { count: customPacks.length })
      : t("需要繁體中文、日文等其他语系？先导出模板，交给 AI 翻译后放到 Agent Deck/locales/ 即可。"),
    langChoices,
    selectedLang,
    (val) => { p.setUiLanguage(val); },
  );
  const langBtns = langCard.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(langBtns, t("导出语言模板"), () => p.exportLocaleTemplateFile());
  tab.bigButton(langBtns, t("重新扫描语言包"), () => {
    const packs = p.reloadLocales();
    tab.display();
    new Notice(packs.length
      ? t("已扫描到 {count} 个自定义语言包", { count: packs.length })
      : t("暂未发现自定义语言包（目录：Agent Deck/locales/）"));
  });
  const flowCard = tab.card(
    body,
    t("核心结构与信息流转"),
    t("Markdown 为正本：提取上下文委派给 22 家内置或自定义 Agent，只读采集日志回写状态与结论，再沉淀为回顾、长期记忆与外部 MCP / CLI 上下文服务。"),
  );
  const diagramEl = flowCard.createDiv({ cls: "ad-about-diagram" });
  tab.renderAboutDiagram(diagramEl);
  const guide = tab.card(body, t("常用操作"));
  const rows = [
    [t("整理日志版面"), t("Ctrl+Alt+L，或点击面板的「整理日志版面」")],
    [t("管理侧边栏"), t("点击 Agents 右上角「管理」，拖动调整顺序")],
    [t("查看与扫描"), t("点击会话打开；在 Agent 菜单中扫描")],
    [t("从笔记委派"), t("点击任务行末尾把手，或拖到 Agent 卡片")],
    [t("绑定已有会话"), t("在任务与会话卡片之间拖放")],
    [t("保存工作记录"), t("在「记录」中开启自动会话记录，在 Dreaming 中整理记忆")],
  ];
  for (const [title, text] of rows) {
    const row = guide.createDiv({ cls: "ad-about-guide" });
    row.createDiv({ cls: "ad-about-guide__title", text: title });
    row.createDiv({ cls: "ad-about-guide__text", text });
  }
}
