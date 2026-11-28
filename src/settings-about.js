// Agent Deck — settings tab: About, Language, Architecture Diagram, Common Operations & Support.

import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, AGENT_ORDER } from "./constants.js";
import { agentIcon } from "./icons.js";
import { writeClipboard } from "./host-bridge.js";
import { t, currentLanguage, listCustomLocales } from "./i18n.js";

export function aboutArchitectureMermaid(lang) {
  if (lang === "en") {
    return [
      "```mermaid",
      "flowchart LR",
      '  subgraph NOTE["Obsidian Journal & Notes"]',
      "    direction TB",
      '    Task["Task Line / In-Place Board\\nGrip · Drag · @agent · Mirror"]',
      '    Views["Multi-View & Reading Preview\\nOutline · Table · Cards · Timeline · Export"]',
      "  end",
      '  subgraph HARNESS["Delegation & Guardrails"]',
      '    Ctx["Harness Context & Policy\\nAncestors · Wikilinks · Skills · Allowlist"]',
      "  end",
      '  subgraph AGENTS["14 Built-in + Custom ACP Agents"]',
      "    direction TB",
      '    Run["Runners\\nACP/CLI · Desktop · Terminal"]',
      '    Logs["Local Logs & Hooks\\nJSONL · SQLite (Read-only)"]',
      "  end",
      '  subgraph DECK["Agent Deck Control & Sync"]',
      "    direction TB",
      '    Panel["Sidebar & Pinned macOS Bar\\nLive Status · Alerts · Jump"]',
      '    Sync["Journal Auto-Sync\\nStatus · Conclusions · Combined Metrics"]',
      "  end",
      '  subgraph INSIGHT["Review · Security & Memory"]',
      "    direction TB",
      '    Dash["Dashboard & Security Replay\\nHeatmap · Multi-Session Tasks · Audit"]',
      '    Dream["Dreaming Memory\\nFacts/Patterns · Memory Base & Board"]',
      "  end",
      '  Task -->|"Delegate"| Ctx',
      '  Ctx -->|"Launch / Resume"| Run',
      '  Run -->|"Transcripts & Events"| Logs',
      '  Logs -->|"Incremental Scan"| Panel',
      '  Panel <-->|"Drag Bind / Jump"| Task',
      '  Logs -->|"00:00 Split & Noise Filter"| Sync',
      '  Sync -->|"Write Back"| Views',
      '  Logs -->|"Usage & Security Replay"| Dash',
      '  Dash -.->|"Allowlist Guardrails"| Ctx',
      '  Views -->|"Daily Evidence"| Dash',
      '  Views -->|"14-Day Evidence"| Dream',
      "```",
    ].join("\n");
  }
  return [
    "```mermaid",
    "flowchart LR",
    '  subgraph NOTE["Obsidian 日记与笔记"]',
    "    direction TB",
    '    Task["任务行 / 原地分形看板\\n把手 · 拖拽 · @agent · 镜像卡"]',
    '    Views["同源四视图与阅读预览\\n大纲 · 表格 · 卡片 · 时间线 · 导出"]',
    "  end",
    '  subgraph HARNESS["委派与安全护栏"]',
    '    Ctx["Harness 上下文与策略\\n母项链 · 双链 · 技能卡 · 白名单"]',
    "  end",
    '  subgraph AGENTS["14 家内置 + 自定义 ACP Agent"]',
    "    direction TB",
    '    Run["执行端\\n后台 ACP/CLI · 桌面版 · 终端"]',
    '    Logs["本机会话日志 / Hooks\\nJSONL · SQLite（只读数据源）"]',
    "  end",
    '  subgraph DECK["Agent Deck 控制与回写"]',
    "    direction TB",
    '    Panel["侧栏甲板 · 置顶 macOS 菜单栏\\n实时状态 · 待确认提醒 · 直达跳转"]',
    '    Sync["日志自动回写引擎\\n状态 · 结论 · 多会话合计时段"]',
    "  end",
    '  subgraph INSIGHT["回顾 · 安全与长期记忆"]',
    "    direction TB",
    '    Dash["协作回顾与安全回放\\n热力图 · 跨会话任务 · 离线审计"]',
    '    Dream["Dreaming 长期记忆\\n提炼偏好规律 · 记忆看板与 Base"]',
    "  end",
    '  Task -->|"委派任务"| Ctx',
    '  Ctx -->|"启动 / 续聊"| Run',
    '  Run -->|"写入对话与事件"| Logs',
    '  Logs -->|"只读增量扫描"| Panel',
    '  Panel <-->|"拖放绑定 / 跳转"| Task',
    '  Logs -->|"零点分割与口语过滤"| Sync',
    '  Sync -->|"写回原任务块"| Views',
    '  Logs -->|"用量与安全回放"| Dash',
    '  Dash -.->|"白名单闭环"| Ctx',
    '  Views -->|"日记证据归属"| Dash',
    '  Views -->|"近 14 天证据"| Dream',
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
    Renderer.render(tab.plugin.app, md, el, "", tab._aboutComp).catch(() => {
      el.empty();
      el.createEl("pre", { cls: "ad-about-diagram__raw", text: md.replace(/^```mermaid\n|\n```$/g, "") });
    });
    return;
  }
  el.createEl("pre", { cls: "ad-about-diagram__raw", text: md.replace(/^```mermaid\n|\n```$/g, "") });
}

export function renderAboutTab(tab, body) {
  const p = tab.plugin;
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
    t("从笔记委派，本机只读采集多端日志，状态与结论回写原任务，再沉淀为回顾数据与长期记忆。"),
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
  const c = tab.card(body, t("版本与支持"));
  const meta = c.createDiv({ cls: "ad-about-meta" });
  meta.createDiv({ text: t("版本 {version} · Apache-2.0 License", { version: p.manifest.version }) });
  meta.createDiv({ text: t("欢迎在 GitHub Issues 反馈 bug，或在 Roadmap 提交建议并为你期待的方向投票。") });
  tab.rowToggle(c, t("启动时自动检查新版本"), t("每天最多检查一次 GitHub Releases，有新版时提示并提供一键跳转更新"), p.settings.updateCheck !== false, (v) => { p.settings.updateCheck = v; p.saveSettings(); });
  const btns = c.createDiv({ cls: "ad-btnrow" });
  const checkBtn = tab.bigButton(btns, t("检查更新"), async () => {
    if (checkBtn.disabled) return;
    checkBtn.disabled = true;
    try { await p.checkForUpdates({ manual: true }); } finally { checkBtn.disabled = false; }
  });
  tab.bigButton(btns, t("打开 GitHub 仓库"), () => p.openExternal("https://github.com/MatsuriMW/obsidian-agent-deck"));
  tab.bigButton(btns, t("反馈 Issue"), () => p.openExternal("https://github.com/MatsuriMW/obsidian-agent-deck/issues"));
  tab.bigButton(btns, t("查看 Roadmap"), () => p.openExternal("https://matsuri.site/portfolio/journal-workflow/#whistlist"));
  tab.bigButton(btns, t("复制调试信息"), async () => {
    const text = JSON.stringify({ version: p.manifest.version, settings: p.settings, files: p.usage.files.size, sessions: p.usage.meta.size, errors: p.usage.errors }, null, 2);
    writeClipboard(text, { app: p.app });
    new Notice(t("调试信息已复制"));
  });
}
