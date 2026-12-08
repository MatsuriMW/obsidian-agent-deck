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
      '  subgraph NOTE["Your Notes (Markdown)"]',
      "    direction TB",
      '    Task["Tasks & Planning\\nJournal · Scheduled · Boards · Q&A"]',
      '    Views["Views & Export\\n4 Views · Export · Work Logs (D/W/M)"]',
      "  end",
      '  subgraph PREP["Context & Handoff"]',
      "    direction TB",
      '    Ctx["Context Gathering\\nLinked Notes · Skills · Privacy Filters"]',
      '    Relay["Drafts & Task Relay\\nPre-Send Preview · Switch Agent · Handoff Pack"]',
      "  end",
      '  subgraph AGENTS["Your AI Tools"]',
      "    direction TB",
      '    Run["22 Built-in + Remote & Custom\\nLocal Clients · Remote Servers · Custom Sources"]',
      '    Logs["Activity Records (Read-Only)\\nTrack Progress & Results · Touch Nothing"]',
      "  end",
      '  subgraph DECK["Control & Sync"]',
      "    direction TB",
      '    Panel["Unified Overview\\nSidebar · macOS Menu Bar · Reply Inbox"]',
      '    Sync["Note Write-Back\\nDaily Split · Active Time & Summary · Keep Edits"]',
      "  end",
      '  subgraph MEMORY["Review & Memory"]',
      "    direction TB",
      '    Insight["Review & Dreaming\\nInsights · Memory Graph · Glossary · Approval"]',
      '    Share["Shared Memory & Lookup\\nPrivate by Default · Selective Share · On-Demand"]',
      "  end",
      '  Task -->|"Delegate"| Ctx',
      '  Ctx -->|"Prepare"| Relay',
      '  Relay -->|"Start / Continue"| Run',
      '  Run -->|"Conversations"| Logs',
      '  Logs -->|"Auto Track"| Panel',
      '  Panel <-->|"Drag Bind / Jump"| Task',
      '  Logs -->|"Summarize"| Sync',
      '  Sync -->|"Write Back"| Views',
      '  Logs -->|"Usage & History"| Insight',
      '  Views -->|"Note Evidence"| Insight',
      '  Insight -.->|"Confirmed Memory"| Ctx',
      '  Insight <-->|"Review & Publish"| Share',
      '  Share -.->|"Read On Demand"| Run',
      "```",
    ].join("\n");
  }
  if (lang === "zh-TW") {
    return [
      "```mermaid",
      "flowchart LR",
      '  subgraph NOTE["你的筆記（Markdown 正本）"]',
      "    direction TB",
      '    Task["任務與規劃\\n日記任務 · 定時派發 · 看板 · 問答"]',
      '    Views["檢視與匯出\\n四視圖切換 · 匯出 · 工作日誌（日/週/月）"]',
      "  end",
      '  subgraph PREP["上下文與交接"]',
      "    direction TB",
      '    Ctx["按需整理上下文\\n關聯筆記 · 技能說明 · 隱私排除"]',
      '    Relay["草稿與任務接力\\n派發前預覽 · 換 Agent 接力 · 交接包"]',
      "  end",
      '  subgraph AGENTS["你的 AI 工具"]',
      "    direction TB",
      '    Run["22 家內建 + 遠端與自訂\\n本機用戶端 · 遠端伺服器 · 自訂接入"]',
      '    Logs["本機工作記錄（唯讀）\\n只讀取進度與結果 · 不改原用戶端"]',
      "  end",
      '  subgraph DECK["總控與回寫"]',
      "    direction TB",
      '    Panel["統一看管\\n側邊欄 · macOS 選單欄 · 回覆信箱"]',
      '    Sync["自動寫回筆記\\n按天歸檔 · 活躍時長與結論 · 保留手寫"]',
      "  end",
      '  subgraph MEMORY["回顧與長期記憶"]',
      "    direction TB",
      '    Insight["回顧與 Dreaming\\n協作回顧 · 記憶圖譜 · 術語表 · 人工確認"]',
      '    Share["記憶共享與檢索\\n預設私有 · 按條/專案共享 · 按需查詢"]',
      "  end",
      '  Task -->|"派發任務"| Ctx',
      '  Ctx -->|"整理確認"| Relay',
      '  Relay -->|"啟動 / 續聊"| Run',
      '  Run -->|"產生對話"| Logs',
      '  Logs -->|"自動追蹤"| Panel',
      '  Panel <-->|"拖放綁定 / 跳轉"| Task',
      '  Logs -->|"整理彙整"| Sync',
      '  Sync -->|"寫回原任務"| Views',
      '  Logs -->|"用量與記錄"| Insight',
      '  Views -->|"筆記沉澱"| Insight',
      '  Insight -.->|"已確認記憶"| Ctx',
      '  Insight <-->|"審閱與發布"| Share',
      '  Share -.->|"外部按需讀取"| Run',
      "```",
    ].join("\n");
  }
  return [
    "```mermaid",
    "flowchart LR",
    '  subgraph NOTE["你的笔记（Markdown 正本）"]',
    "    direction TB",
    '    Task["任务与规划\\n日记任务 · 定时派发 · 看板 · 问答"]',
    '    Views["查看与导出\\n四视图切换 · 导出 · 工作日志（日/周/月）"]',
    "  end",
    '  subgraph PREP["上下文与交接"]',
    "    direction TB",
    '    Ctx["按需整理上下文\\n关联笔记 · 技能说明 · 隐私排除"]',
    '    Relay["草稿与任务接力\\n派发前预览 · 换 Agent 接力 · 交接包"]',
    "  end",
    '  subgraph AGENTS["你的 AI 工具"]',
    "    direction TB",
    '    Run["22 家内置 + 远端与自定义\\n本机客户端 · 远端服务器 · 自定义接入"]',
    '    Logs["本地工作记录（只读）\\n只读取进度与结果 · 不改原客户端"]',
    "  end",
    '  subgraph DECK["总控与回写"]',
    "    direction TB",
    '    Panel["统一看管\\n侧边栏 · macOS 菜单栏 · 回复信箱"]',
    '    Sync["自动写回笔记\\n按天归档 · 活跃时长与结论 · 保留手写"]',
    "  end",
    '  subgraph MEMORY["回顾与长期记忆"]',
    "    direction TB",
    '    Insight["回顾与 Dreaming\\n协作回顾 · 记忆图谱 · 术语表 · 人工确认"]',
    '    Share["记忆共享与检索\\n默认私有 · 按条/项目共享 · 按需查询"]',
    "  end",
    '  Task -->|"派发任务"| Ctx',
    '  Ctx -->|"整理确认"| Relay',
    '  Relay -->|"启动 / 续聊"| Run',
    '  Run -->|"产生对话"| Logs',
    '  Logs -->|"自动追踪"| Panel',
    '  Panel <-->|"拖放绑定 / 跳转"| Task',
    '  Logs -->|"整理汇总"| Sync',
    '  Sync -->|"写回原任务"| Views',
    '  Logs -->|"用量与记录"| Insight',
    '  Views -->|"笔记沉淀"| Insight',
    '  Insight -.->|"已确认记忆"| Ctx',
    '  Insight <-->|"审阅与发布"| Share',
    '  Share -.->|"外部按需读取"| Run',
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
  tab.bigButton(btns, t("我们的愿景"), () => p.openExternal("https://matsuri.site/portfolio/journal-workflow/#vision"));
  tab.bigButton(btns, t("复制调试信息"), async () => {
    const text = JSON.stringify({ version: p.manifest.version, settings: p.settings, files: p.usage.files.size, sessions: p.usage.meta.size, errors: p.usage.errors }, null, 2);
    writeClipboard(text, { app: p.app });
    new Notice(t("调试信息已复制"));
  });

  const intro = tab.card(body, "Agent Deck", t("在 Obsidian 里追踪会话、委派任务、保存 AI 工作记录。"));
  intro.addClass("ad-about-intro");
  const agentsBody = tab.subDetails(intro, "about-agents", t("支持的内置 Agent"), false, "", {
    count: AGENT_ORDER.length,
  });
  const agents = agentsBody.createDiv({ cls: "ad-about-agents" });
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
    t("一切以本地 Markdown 笔记为正本：整理上下文派发给 22 家内置、远端或自定义 Agent，只读追踪进度并回写结论与工作日志，再经人工确认沉淀为长期记忆与可共享的知识，反哺后续任务。"),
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
