// Agent Deck — settings tab: About, Language, Architecture Diagram, Common Operations & Support.

import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, AGENT_ORDER } from "../../constants.js";
import { agentIcon } from "../icons.js";
import { hostManagesPluginUpdates, writeClipboard, isDesktopHost, vaultConfigDir } from "../../host/host-bridge.js";
import { t, currentLanguage, listCustomLocales } from "../../i18n.js";
import { getAvailableUpdate } from "../../core/update-check.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import xhsGroupQr from "../../../assets/xhs-group-qr.png";

const AUTHOR_DOUYIN_URL = "https://v.douyin.com/jZEnPKH5etA/";
const AUTHOR_XHS_URL = "https://www.xiaohongshu.com/user/profile/622da76b00000000100083ac";
const GROUP_DOUYIN_URL = "https://v.douyin.com/group/730667959339";
const GROUP_XHS_URL = "https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#community";
const GROUP_DISCORD_URL = "https://discord.gg/hVPpAnChv7";
const SVG_NS = "http://www.w3.org/2000/svg";
const OTHER_WORKS = Object.freeze([
  {
    id: "nautilus-spiral",
    name: "Nautilus Spiral",
    descKey: "把今天画成一条螺旋：固定事件钉时刻、待办按序填缝，与 Agent Deck 同源联动",
    source: "obsidian",
    url: "https://community.obsidian.md/plugins/nautilus-spiral",
  },
  {
    id: "whiteboard-sidebar",
    nameKey: "白板侧边栏",
    descKey: "为长 AI 对话提供三级认知目录、思维链白板与全局泳道",
    source: "github",
    url: "https://github.com/MatsuriMW/whiteboard-sidebar",
  },
  {
    id: "notchpad",
    nameKey: "刘海记",
    descKey: "贴合 MacBook 刘海的原生 Swift 速记、待办与日程浮卡",
    source: "github",
    url: "https://github.com/MatsuriMW/notchpad",
  },
  {
    id: "roam-backlinks",
    name: "Roam Backlinks",
    descKey: "按块就地编辑反链、面包屑展开上下文与带反链导出 PDF",
    source: "obsidian",
    url: "https://community.obsidian.md/plugins/roam-backlinks",
  },
  {
    id: "logseq-style-tasks",
    name: "Logseq Style Tasks",
    descKey: "Logseq 风格关键词任务（TODO / DOING / DONE）、优先级简写与循环快捷键",
    source: "obsidian",
    url: "https://community.obsidian.md/plugins/logseq-style-tasks",
  },
  {
    id: "blog",
    nameKey: "我的博客",
    descKey: "记录工具设计、AI 协作工作流与长期思考的个人主页",
    source: "blog",
    url: "https://matsuri.site/",
  },
]);
const WORK_SOURCE_LABELS = Object.freeze({
  obsidian: "Obsidian",
  github: "GitHub",
  blog: "matsuri.site",
});

function renderAuthorSocialIcon(host, kind) {
  const doc = host?.ownerDocument;
  if (!doc || typeof doc.createElementNS !== "function") return;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const addNode = (tag, attrs) => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  };
  if (kind === "douyin") {
    addNode("path", {
      fill: "currentColor",
      d: "M16.6 5.82s.51.5 0 0A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6 0-1.72 1.66-3.01 3.37-2.48V9.66c-3.45-.46-6.47 2.22-6.47 5.64 0 3.33 2.76 5.7 5.69 5.7 3.14 0 5.69-2.55 5.69-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3s-1.88.09-3.24-1.48z",
    });
  } else if (kind === "discord") {
    addNode("path", {
      fill: "currentColor",
      d: "M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z",
    });
  } else {
    addNode("rect", { x: "2", y: "2", width: "20", height: "20", rx: "5.5", fill: "none", stroke: "currentColor", "stroke-width": "1.8" });
    addNode("path", { d: "M9.2 6.5 7 9.8h2.6l-2.4 3.4h2.5M6.8 16.5l3.1-.9", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" });
    addNode("path", { d: "M12.2 8.2h5.2M14.8 8.2v7.6M11.6 15.8h6.4", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" });
  }
  host.appendChild(svg);
}

export function aboutArchitectureMermaid(lang) {
  if (lang === "en") {
    return [
      "```mermaid",
      "flowchart LR",
      '  subgraph NOTE["Your Notes (Markdown)"]',
      "    direction TB",
      '    Task["Tasks & Planning\\nJournals · Staged Queue & Scheduled · Project Notes · 5-Col Board · Q&A"]',
      '    Views["Views & Logs\\n4 Views (Table Default) · Cross-Day Ref · Work Logs (D/W/M)"]',
      "  end",
      '  subgraph PREP["Context & Handoff"]',
      "    direction TB",
      '    Ctx["Context Gathering\\nOutline · Wikilinks · Project Rules & Symlink · Skills · Privacy Filter"]',
      '    Relay["Drafts & Task Relay\\nPre-Send Preview · Switch Agent · Portable Handoff Pack"]',
      "  end",
      '  subgraph AGENTS["Your AI Tools"]',
      "    direction TB",
      '    Run["22 Built-in + Remote & Custom\\nLocal CLI & Desktop · Remote Servers · Custom Sources"]',
      '    Logs["Activity Records (Read-Only)\\nIncremental Tracking · Archive Sync · Touch Nothing"]',
      "  end",
      '  subgraph DECK["Control & Write-Back"]',
      "    direction TB",
      '    Panel["Unified Overview\\nSidebar (Overview / Projects) · Task Board · Reply Inbox · Menu Bar"]',
      '    Sync["Note Write-Back\\nDaily Sort & Group · Active Time & Summary · Keep Edits"]',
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
      '    Task["任務與規劃\\n日記 · 待派發佇列與定時 · 專案筆記 · 5 欄看板 · 問答"]',
      '    Views["檢視與日誌\\n四視圖（預設表格）· 跨天引用 · 工作日誌（日/週/月）"]',
      "  end",
      '  subgraph PREP["上下文與交接"]',
      "    direction TB",
      '    Ctx["按需整理上下文\\n大綱與雙鏈 · 專案規則與軟連結 · 技能卡 · 隱私過濾"]',
      '    Relay["草稿與任務接力\\n派發前預覽 · 換 Agent 接力 · 通用交接包"]',
      "  end",
      '  subgraph AGENTS["你的 AI 工具"]',
      "    direction TB",
      '    Run["22 家內建 + 遠端與自訂\\n本機 CLI 與桌面 · 遠端伺服器 · 自訂追蹤源"]',
      '    Logs["本機工作記錄（唯讀）\\n增量只讀追蹤 · 歸檔狀態連動 · 不改原用戶端"]',
      "  end",
      '  subgraph DECK["總控與回寫"]',
      "    direction TB",
      '    Panel["統一看管\\n側邊欄（總覽 / 專案）· 專案任務看板 · 回覆信箱 · 選單欄"]',
      '    Sync["自動寫回筆記\\n按專案分組與排序 · 活躍時長與結論 · 保留手寫"]',
      "  end",
      '  subgraph MEMORY["回顧與長期記憶"]',
      "    direction TB",
      '    Insight["回顧與 Dreaming\\n協作回顧 · 記憶圖譜 · 術語表 · 人工確認"]',
      '    Share["記憶共享與檢索\\n預設私有 · 按條/專案共享 · 外部按需查詢"]',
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
    '    Task["任务与规划\\n日记 · 待派发队列与定时 · 项目笔记 · 5 列看板 · 问答"]',
    '    Views["视图与日志\\n四视图（默认表格）· 跨天引用 · 工作日志（日/周/月）"]',
    "  end",
    '  subgraph PREP["上下文与交接"]',
    "    direction TB",
    '    Ctx["按需整理上下文\\n大纲与双链 · 项目规则与软链接 · 技能卡 · 隐私过滤"]',
    '    Relay["草稿与任务接力\\n派发前预览 · 换 Agent 接力 · 通用交接包"]',
    "  end",
    '  subgraph AGENTS["你的 AI 工具"]',
    "    direction TB",
    '    Run["22 家内置 + 远端与自定义\\n本机 CLI 与桌面 · 远端服务器 · 自定义追踪源"]',
    '    Logs["本地工作记录（只读）\\n增量只读追踪 · 归档状态联动 · 不改原客户端"]',
    "  end",
    '  subgraph DECK["总控与回写"]',
    "    direction TB",
    '    Panel["统一看管\\n侧边栏（总览 / 项目）· 项目任务看板 · 回复信箱 · 菜单栏"]',
    '    Sync["自动写回笔记\\n按项目分组与排序 · 活跃时长与结论 · 保留手写"]',
    "  end",
    '  subgraph MEMORY["回顾与长期记忆"]',
    "    direction TB",
    '    Insight["回顾与 Dreaming\\n协作回顾 · 记忆图谱 · 术语表 · 人工确认"]',
    '    Share["记忆共享与检索\\n默认私有 · 按条/项目共享 · 外部按需查询"]',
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
  const localeDir = `${String(p.manifestDir || `${vaultConfigDir(p.app)}/plugins/${p.manifest?.id || "agent-deck"}`).replace(/\\/g, "/").replace(/\/+$/, "")}/locales/`;

  const intro = body.createDiv({ cls: "ad-card ad-about-intro" });
  tab.registerToc?.(intro, "Agent Deck");
  const introHead = intro.createDiv({ cls: "ad-card__head" });
  const brand = introHead.createDiv({ cls: "ad-about-brand" });
  brand.createDiv({ cls: "ad-card__title", text: "Agent Deck" });
  brand.createSpan({ cls: "ad-about-version-pill", text: `v${p.manifest.version}` });
  introHead.createDiv({ cls: "ad-card__sub", text: t("在 Obsidian 里追踪会话、委派任务、保存 AI 工作记录。") });

  const metaRows = intro.createDiv({ cls: "ad-about-meta-rows" });
  const authorRow = metaRows.createDiv({ cls: "ad-about-meta-row ad-about-author" });
  authorRow.createSpan({ cls: "ad-about-meta-label", text: t("开发者") });
  const authorVal = authorRow.createDiv({ cls: "ad-about-meta-value" });
  authorVal.createSpan({ cls: "ad-about-dev-name", text: t("马自立") });
  const socialLinks = authorVal.createSpan({ cls: "ad-about-author__links" });
  for (const [kind, label, url] of [
    ["douyin", t("抖音"), AUTHOR_DOUYIN_URL],
    ["xiaohongshu", t("小红书"), AUTHOR_XHS_URL],
  ]) {
    const socialBtn = socialLinks.createEl("button", {
      cls: "ad-about-social-btn",
      attr: { type: "button", title: label, "aria-label": label, "data-social": kind },
    });
    renderAuthorSocialIcon(socialBtn, kind);
    socialBtn.createSpan({ cls: "ad-about-social-text", text: label });
    socialBtn.onclick = () => p.openExternal?.(url);
  }
  const groupRow = metaRows.createDiv({ cls: "ad-about-meta-row ad-about-author ad-about-community" });
  groupRow.createSpan({ cls: "ad-about-meta-label", text: t("用户群") });
  const groupVal = groupRow.createDiv({ cls: "ad-about-meta-value" });
  const groupLinks = groupVal.createSpan({ cls: "ad-about-author__links" });
  for (const [kind, shortLabel, label, url] of [
    ["douyin", t("抖音群"), t("抖音用户群"), GROUP_DOUYIN_URL],
    ["xiaohongshu", t("小红书群"), t("小红书用户群（悬停扫码，点击查看最新口令）"), GROUP_XHS_URL],
    ["discord", "Discord", t("Discord 用户群"), GROUP_DISCORD_URL],
  ]) {
    const host = kind === "xiaohongshu" ? groupLinks.createSpan({ cls: "ad-about-qr-wrap" }) : groupLinks;
    const communityBtn = host.createEl("button", {
      cls: "ad-about-social-btn",
      attr: { type: "button", title: label, "aria-label": label, "data-community": kind },
    });
    renderAuthorSocialIcon(communityBtn, kind);
    communityBtn.createSpan({ cls: "ad-about-social-text", text: shortLabel });
    communityBtn.onclick = () => p.openExternal?.(url);
    if (kind === "xiaohongshu") {
      const pop = host.createDiv({ cls: "ad-about-qr-pop", attr: { role: "tooltip" } });
      pop.createEl("img", {
        cls: "ad-about-qr-pop__img",
        attr: { src: xhsGroupQr, alt: t("小红书用户群二维码") },
      });
      pop.createDiv({ cls: "ad-about-qr-pop__cap", text: t("扫码加入小红书群") });
    }
  }
  const agentsBody = tab.subDetails(intro, "about-agents", t("支持的内置 Agent"), false, "", {
    count: AGENT_ORDER.length,
  });
  const agents = agentsBody.createDiv({ cls: "ad-about-agents" });
  for (const id of AGENT_ORDER) {
    const agent = agents.createDiv({ cls: "ad-about-agent" });
    agentIcon(agent.createSpan({ cls: "ad-glyph" }), id);
    agent.createSpan({ text: AGENTS[id].name });
  }

  const worksCard = tab.card(body, t("其他作品"), t("同样以本地文件与清晰记号为核心的插件、工具与文字"));
  worksCard.addClass("ad-about-works");
  const worksList = worksCard.createDiv({ cls: "ad-about-works-list" });
  for (const work of OTHER_WORKS) {
    const srcLabel = WORK_SOURCE_LABELS[work.source] || "GitHub";
    const itemBtn = worksList.createEl("button", {
      cls: "ad-about-work-item",
      attr: { type: "button", "data-work": work.id, title: work.url },
    });
    const main = itemBtn.createDiv({ cls: "ad-about-work-main" });
    main.createDiv({ cls: "ad-about-work-name", text: work.nameKey ? t(work.nameKey) : work.name });
    main.createDiv({ cls: "ad-about-work-desc", text: t(work.descKey) });
    itemBtn.createSpan({
      cls: "ad-about-work-src",
      text: `${srcLabel} ↗`,
      attr: { "data-source": work.source },
    });
    itemBtn.onclick = () => p.openExternal?.(work.url);
  }

  const c = tab.card(body, t("版本与支持"));
  c.addClass("ad-about-support");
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
    tab.bigButton(updActs, t("去更新"), () => p.openExternal?.(availableUpdate.url), "ad-btn--cta");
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
  tab.bigButton(btns, t("查看 Wiki 文档"), () => p.openExternal?.(t("https://github.com/MatsuriMW/obsidian-agent-deck/wiki")), "ad-btn--cta");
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
  tab.bigButton(btns, t("复制调试信息"), async () => {
    const text = JSON.stringify({ version: p.manifest.version, settings: p.settings, files: p.usage.files.size, sessions: p.usage.meta.size, errors: p.usage.errors }, null, 2);
    writeClipboard(text, { app: p.app });
    new Notice(t("调试信息已复制"));
  });

  const linksRow = c.createDiv({ cls: "ad-about-links" });
  const supportLinks = [
    ["打开 GitHub 仓库", "https://github.com/MatsuriMW/obsidian-agent-deck"],
    ["反馈 Issue", "https://github.com/MatsuriMW/obsidian-agent-deck/issues"],
    ["查看 Roadmap", "https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#wishlist"],
    ["我们的愿景", "https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#vision"],
  ];
  supportLinks.forEach(([key, url], idx) => {
    if (idx > 0) linksRow.createSpan({ cls: "ad-about-link-sep", text: "·", attr: { "aria-hidden": "true" } });
    const linkBtn = linksRow.createEl("button", {
      cls: "ad-about-link-btn",
      text: t(key),
      attr: { type: "button" },
    });
    linkBtn.onclick = () => p.openExternal?.(url);
  });
  const langCard = tab.card(
    body,
    t("界面语言"),
    t("选择插件界面语言并持久保存在设置中，更新插件不会重置。也可以把翻译好的 JSON 语言包放到 Vault 的 {dir} 目录（如 zh-TW.json、ja.json）。", { dir: localeDir }),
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
      : t("需要繁體中文、日文等其他语系？先导出模板，交给 AI 翻译后放到 {dir} 即可。", { dir: localeDir }),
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
      : t("暂未发现自定义语言包（目录：{dir}）", { dir: localeDir }));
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
