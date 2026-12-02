import { MarkdownView } from "obsidian";
import { hostManagesPluginUpdates, isDesktopHost } from "./host-bridge.js";
import { blockAt } from "./delegation.js";
import { RECORD_MENU_SECTION as RECORD_SECTION, createRecordMenuSection } from "./record-menu.js";
import * as J from "./journal.js";
import { t } from "./i18n.js";
import { selectedTaskLines, openBatchStatusMenu, populateBatchStatusMenu } from "./task-status.js";
import { activeJob } from "./workflow.js";

export function registerPluginMenus(plugin) {
  if (typeof plugin.app.workspace?.on !== "function") return;
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor) => {
    const cm = editor?.cm;
    if (!cm) return;
    const cursorLine = editor.getCursor().line;
    const cursorRaw = editor.getLine(cursorLine) || "";
    const isRecord = J.CONTEXT_RECORD_RE.test(cursorRaw);
    const canPinCursor = isRecord
      || /^\s*(?:[-*+]|\d+[.)])\s+(?:TODO|todo)\s+🤖\s/.test(cursorRaw)
      || Boolean(J.kwLine(cursorRaw)?.kw);
    // 光标所在那一段只要能当任务发出去，右键就给委派（和行尾箭头同一个口径）。
    const canDelegateCursor = Boolean(cursorRaw.trim()) && !/^\s*<!--/.test(cursorRaw);
    const selected = selectedTaskLines(cm.state.doc, cm.state.selection);
    if (!selected.length && !canPinCursor && !canDelegateCursor) return;
    // AI 记录的右键菜单整组放在最上面，Pin 排第一；记录菜单不配图标。
    const canSection = createRecordMenuSection(menu);
    const addRecordItem = (build) => {
      menu.addItem((item) => {
        if (canSection && typeof item.setSection === "function") item.setSection(RECORD_SECTION);
        return build(item);
      });
    };
    if (canPinCursor) {
      const pinned = J.hasPinMarker(cursorRaw);
      addRecordItem((item) =>
        item
          .setTitle(pinned ? t("取消 Pin（恢复常规折叠）") : t("Pin 为关键记录（折叠不隐藏 · Dreaming 优先）"))
          .onClick(() => {
            const file = plugin.app.workspace.getActiveFile();
            if (file) plugin.toggleRecordPin(file.path, cursorLine, { editor });
          }),
      );
    }
    const activePath = plugin.app.workspace.getActiveFile()?.path || "";
    if (canDelegateCursor && activePath) plugin.addDelegateMenuItems(menu, activePath, cursorLine, addRecordItem);
    if (isRecord) {
      const lines = editor.getValue().split("\n");
      const parentLine = plugin.parentTimelineLine(lines, cursorLine);
      const session = parentLine >= 0 ? plugin.recordSessionAt(lines, parentLine) : null;
      addRecordItem((item) => {
        item.setTitle(t("复制这一轮"));
        if (typeof item.setSubmenu === "function") {
          const sub = item.setSubmenu();
          sub.addItem((entry) => entry.setTitle(t("复制任务与结论")).onClick(() => plugin.copyRecordLine(cursorRaw, "all")));
          sub.addItem((entry) => entry.setTitle(t("只复制结论")).onClick(() => plugin.copyRecordLine(cursorRaw, "conclusion")));
        } else {
          item.onClick(() => plugin.copyRecordLine(cursorRaw, "all"));
        }
      });
      if (session) addRecordItem((item) => item.setTitle(t("查看这一轮的原会话")).onClick(() => plugin.openConversation(session)));
      if (parentLine >= 0) {
        addRecordItem((item) => item.setTitle(t("跳到母任务")).onClick(() => {
          editor.setCursor({ line: parentLine, ch: 0 });
          editor.scrollIntoView({ from: { line: parentLine, ch: 0 }, to: { line: parentLine, ch: 0 } }, true);
        }));
      }
      addRecordItem((item) => {
        item.setTitle(t("删除这一轮记录…"));
        const remove = () => plugin.deleteRecordBlock(editor, cursorLine);
        if (typeof item.setSubmenu === "function") {
          const sub = item.setSubmenu();
          sub.addItem((entry) => entry.setTitle(t("确认删除这一轮记录")).onClick(remove));
          sub.addItem((entry) => entry.setTitle(t("取消")));
        } else {
          item.onClick(remove);
        }
      });
    }
    if (!selected.length) return;
    if (selected.length >= 2) {
      menu.addItem((item) => {
        item.setTitle(t("批量调整 {n} 个块的状态", { n: selected.length })).setIcon("check-square");
        if (typeof item.setSubmenu === "function") {
          populateBatchStatusMenu(item.setSubmenu(), plugin, editor, selected);
        } else {
          item.onClick(() => openBatchStatusMenu(plugin, editor));
        }
      });
    }
    menu.addItem((item) =>
      item.setTitle(t("合并成组（Group rows）")).setIcon("folder-plus").onClick(() => plugin.groupRows(cm)),
    );
  }));
  plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
    if (!file?.path || file.path.startsWith(`${plugin.dreaming.dir}/`)) return;
    const isMd = /\.(?:md|json)$/i.test(file.path);
    const isFolder = Array.isArray(file.children);
    if (!isMd && !isFolder) return;
    menu.addItem((item) =>
      item
        .setTitle(t("导入到 Agent Deck 记忆库…"))
        .setIcon("import")
        .onClick(() => plugin.importVaultTargetToMemory(file)),
    );
  }));
}

export function registerPluginCommands(plugin) {
  plugin.addCommand({ id: "quick-capture-thought", name: t("快速记录到今日日记 / 添加待派发任务（不切笔记）"), callback: () => plugin.openQuickCaptureModal?.() });
  plugin.addCommand({ id: "open-dashboard", name: t("打开 Agent Deck 面板"), callback: () => plugin.activateView() });
  plugin.addCommand({
    id: "open-project-workbench",
    name: t("打开项目协作工作台：小队编排与拆解派发"),
    callback: () => {
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      const line = view?.file && (!view.getMode || view.getMode() === "source") ? view.editor.getCursor().line : -1;
      plugin.openProjectWorkbench(view?.file && line >= 0 && blockAt(view.editor.getValue().split("\n"), line) ? { path: view.file.path, line } : {});
    },
  });
  plugin.addCommand({
    id: "toggle-task-board",
    name: t("当前任务：切换分形看板 / 大纲视图"),
    editorCallback: (editor, view) => plugin.toggleTaskBoardAt(editor, view),
  });
  plugin.addCommand({
    id: "go-to-ancestor",
    name: t("跳到母块（连按一层层往上）"),
    hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowUp" }],
    editorCallback: (editor) => editor.cm && plugin.goToAncestor(editor.cm, false),
  });
  plugin.addCommand({
    id: "go-to-top-ancestor",
    name: t("跳到最上一级的顶格母块"),
    hotkeys: [{ modifiers: ["Mod", "Alt", "Shift"], key: "ArrowUp" }],
    editorCallback: (editor) => editor.cm && plugin.goToAncestor(editor.cm, true),
  });
  plugin.addCommand({
    id: "group-rows",
    name: t("合并成组（Group rows：选中块降一级并新建母块）"),
    hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowDown" }],
    editorCallback: (editor) => editor.cm && plugin.groupRows(editor.cm),
  });
  plugin.addCommand({
    id: "batch-task-status",
    name: t("批量调整选中块的任务状态…"),
    editorCallback: (editor) => plugin.openBatchStatusAt(editor),
  });
  plugin.addCommand({ id: "open-review", name: t("打开 Agent Deck 回顾 Dashboard"), checkCallback: (checking) => {
    if (plugin.settings.experimentalDashboard === false) return false;
    if (!checking) plugin.activateDashboard();
    return true;
  } });
  if (process.platform === "darwin" && !isDesktopHost(plugin.app)) {
    plugin.addCommand({
      id: "open-menubar-panel",
      name: t("打开 macOS 菜单栏面板"),
      callback: async () => {
        if (plugin.settings.showMenuBar === false) {
          plugin.settings.showMenuBar = true;
          await plugin.saveSettings();
          plugin.settingTab?.mbSwitch?.setOn(true);
        }
        await plugin.menubar.start();
        const started = Date.now();
        const wait = setInterval(() => {
          if (plugin.menubar.isAlive() || Date.now() - started > 15000) {
            clearInterval(wait);
            plugin.menubar.show();
          }
        }, 300);
      },
    });
  }
  plugin.addCommand({ id: "open-settings", name: t("打开 Agent Deck 设置"), callback: () => plugin.openSettings() });
  plugin.addCommand({ id: "open-models", name: t("打开 Agent Deck 的管理模型设置"), callback: () => plugin.openSettings("models") });
  plugin.addCommand({ id: "delegate-line", name: t("委派当前任务 / 打开任务操作"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "D" }], editorCallback: (editor, view) => {
    if (view.file) plugin.gripSend({ path: view.file.path, line: editor.getCursor().line, lineText: editor.getLine(editor.getCursor().line) });
  } });
  plugin.addCommand({ id: "task-actions-line", name: t("当前任务：续聊、停止、重新委派"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "A" }], editorCallback: (editor, view) => { if (view.file) plugin.taskActions(view.file.path, editor.getCursor().line); } });
  plugin.addCommand({ id: "reply-question", name: t("回复当前任务的提问（写回 ✍️ 答）"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "R" }], editorCallback: (editor, view) => { if (view?.file) plugin.replyToQuestion(view.file.path, editor); } });
  plugin.addCommand({ id: "reply-question-line", name: t("在提问下补一行「✍️ 答」（直接手写）"), editorCallback: (editor) => plugin.insertReplySlot(editor) });
  plugin.addCommand({ id: "send-handwritten-reply", name: t("把已写好的「✍️ 答」发给会话继续"), editorCallback: (editor, view) => { if (view?.file) plugin.submitWrittenReply(view.file.path, editor); } });
  plugin.addCommand({ id: "reply-inbox-open", name: t("打开回复信箱（非模态，不抢焦点）"), callback: () => plugin.openReplyInbox({ focus: true }) });
  plugin.addCommand({ id: "reply-anchor-thread", name: t("给这一块的问答补块号（老数据，可被双链引用）"), editorCallback: (editor, view) => { if (view?.file) plugin.anchorThread(view.file.path, editor); } });
  plugin.addCommand({ id: "next-attention", name: t("处理下一条需要授权或确认的会话"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "N" }], callback: () => {
    const alerts = [...plugin.attentionAlerts.values()];
    const alert = alerts.find((a) => !a.ambient) || alerts[0];
    if (alert) alert.open(); else plugin.notice(t("目前没有需要授权或确认的会话"));
  } });
  plugin.addCommand({ id: "conversation-line", name: t("查看当前任务的对话、续聊与归档"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "C" }], editorCallback: (editor, view) => plugin.conversationForEditor(editor, view) });
  plugin.addCommand({ id: "open-session-line", name: t("打开光标这一行绑定的会话"), editorCallback: (editor, view) => plugin.openSessionForEditor(editor, view) });
  plugin.addCommand({ id: "merge-task-line", name: t("把当前任务条目与笔记里另一条绑定/合并"), editorCallback: (editor, view) => plugin.openMergeTaskForEditor(editor, view) });
  plugin.addCommand({ id: "stop-task-line", name: t("停止当前任务的执行"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "X" }], editorCallback: (editor, view) => {
    const job = view.file && plugin.jobAtLine(view.file.path, editor.getCursor().line, editor.getLine(editor.getCursor().line));
    if (job && activeJob(job)) plugin.cancelJob(job.id); else plugin.notice(t("当前任务没有可停止的执行"));
  } });
  plugin.addCommand({ id: "scan-now", name: t("重新扫描本机会话并整理今天的日记"), callback: () => plugin.rescanAndLog() });
  plugin.addCommand({ id: "redetect-harnesses", name: t("重新检测本机已安装的 Harness"), callback: () => plugin.redetectHarnesses() });
  plugin.addCommand({ id: "jump-running-project", name: t("跳转到日记正在做的区域"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "J" }], callback: () => plugin.jumpRunningProject() });
  plugin.addCommand({
    id: "done-and-archive-top",
    name: t("标记 DONE 并归档到「已完成」区"),
    hotkeys: [{ modifiers: ["Mod", "Shift"], key: "D" }],
    editorCallback: (editor, view) => plugin.markDoneAndArchive(editor, view),
  });
  plugin.addCommand({ id: "group-active-journal", name: t("当前日记：整理日志版面"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "L" }], callback: () => plugin.organizeJournal() });
  plugin.addCommand({
    id: "toggle-pin-record",
    name: t("Pin / 取消 Pin 当前关键记录（折叠保留 · Dreaming 优先）"),
    editorCallback: (editor, view) => {
      if (!view?.file) return;
      const line = editor.getCursor().line;
      const raw = editor.getLine(line) || "";
      if (!J.CONTEXT_RECORD_RE.test(raw) && !/^\s*(?:[-*+]|\d+[.)])\s+(?:TODO|todo)\s+🤖\s/.test(raw) && !J.kwLine(raw)?.kw) {
        return plugin.notice(t("请把光标放在要 Pin 的 AI 记录或任务行上"));
      }
      plugin.toggleRecordPin(view.file.path, line, { editor });
    },
  });
  plugin.addCommand({ id: "group-done-journal", name: t("当前日记：归档已完成的日志到…"), callback: () => plugin.archiveCompletedJournal() });
  plugin.addCommand({ id: "log-journal", name: t("整理 Agent 会话进今天的日记"), callback: () => plugin.logNowWithMarkerGuard() });
  plugin.addCommand({ id: "dream-now", name: t("Dreaming：整理 AI 记录与用户日志为长期记忆"), callback: () => plugin.dreaming.run(true, { drain: true }) });
  plugin.addCommand({ id: "dream-share", name: t("Dreaming：同步共享长期记忆"), callback: () => plugin.dreaming.sharing.sync() });
  plugin.addCommand({ id: "dream-export", name: t("Dreaming：导出长期记忆 Markdown 副本"), callback: () => plugin.dreaming.exportMemory() });
  plugin.addCommand({ id: "memory-migrate", name: t("记忆：把长期记忆迁移到记忆库（每条一个文件）"), callback: () => plugin.migrateMemoryToFiles() });
  plugin.addCommand({ id: "memory-confirm", name: t("记忆：确认当前这条记忆"), callback: () => plugin.markMemory("有效") });
  plugin.addCommand({ id: "memory-reject", name: t("记忆：拒绝当前这条记忆"), callback: () => plugin.markMemory("已拒绝") });
  plugin.addCommand({ id: "memory-audit", name: t("记忆：体检（来源 / 待审 / 重复）"), callback: () => plugin.auditMemory() });
  plugin.addCommand({ id: "memory-reanchor", name: t("记忆：按原文重新锚定来源（修正行号 / 升级块号）"), callback: () => plugin.reanchorMemory() });
  plugin.addCommand({ id: "memory-anchor-source", name: t("记忆：给被提炼的原文加块号（可从原笔记跳回记忆）"), callback: () => plugin.anchorSourceLines() });
  plugin.addCommand({ id: "memory-backlink-source", name: t("记忆：在原文列表项下加回链（原文 ↔ 记忆 双向）"), callback: () => plugin.backlinkSourceLines() });
  plugin.addCommand({ id: "memory-review", name: t("记忆：逐条审阅（下拉框选状态）"), callback: () => plugin.reviewMemories() });
  plugin.addCommand({ id: "memory-import", name: t("记忆：从 Markdown / JSON 导入到记忆库…"), callback: () => plugin.openMemoryImport() });
  plugin.addCommand({ id: "memory-create", name: t("记忆：新建一条记忆"), callback: () => plugin.openMemoryCreate() });
  plugin.addCommand({ id: "memory-delete", name: t("记忆：删除当前这条记忆"), callback: () => plugin.deleteCurrentMemory() });
  plugin.addCommand({ id: "memory-consolidate", name: t("记忆：巩固去重与冲突整理（Sleep-Time）"), callback: () => plugin.consolidateMemories() });
  plugin.addCommand({ id: "memory-backfill-okf", name: t("记忆：补齐已有记忆的 OKF 元信息（0 Token）"), callback: () => plugin.backfillMemoryOkf() });
  plugin.addCommand({ id: "memory-graph-upgrade", name: t("记忆：一键升级图谱边与短命题文件名（0 Token）"), callback: () => plugin.backfillMemoryOkf({ renameShort: true }) });
  plugin.addCommand({ id: "memory-graph-preset", name: t("记忆：应用推荐关系图谱配色与过滤预设"), callback: () => plugin.applyMemoryGraphPreset("kind") });
  plugin.addCommand({ id: "memory-graph-preset-trust", name: t("记忆：应用关系图谱 OKF 信任度热力预设"), callback: () => plugin.applyMemoryGraphPreset("trust") });
  plugin.addCommand({ id: "memory-archive-deprecated", name: t("记忆：归档超期失效记忆到 archive/"), callback: () => plugin.archiveDeprecatedMemories() });
  plugin.addCommand({ id: "memory-restore-archived", name: t("记忆：恢复当前这条已归档记忆"), callback: () => plugin.restoreCurrentArchivedMemory() });
  plugin.addCommand({ id: "memory-polish-titles", name: t("记忆：用模型润色图谱短命题文件名"), callback: () => plugin.polishMemoryShortTitles() });
  plugin.addCommand({ id: "memory-rules", name: t("记忆：编辑 Dreaming 提取规则"), callback: () => plugin.openMemoryRules() });
  plugin.addCommand({ id: "memory-profile", name: t("记忆：查看 / 刷新常驻画像（常驻画像.md）"), callback: () => plugin.openMemoryProfile() });
  plugin.addCommand({ id: "memory-copy-mcp", name: t("记忆：复制外部 Agent MCP 接入配置"), callback: () => plugin.copyMcpConfig("json", { allowWrite: Boolean(plugin.settings?.dream?.mcp?.allowWrite) }) });
  plugin.addCommand({ id: "plan-task", name: t("规划：把当前这一条拆成 task.md（自带看板结构）"), callback: () => plugin.planTask() });
  plugin.addCommand({ id: "board-file-toggle", name: t("看板：把当前笔记设为 / 取消看板文件"), callback: () => plugin.toggleBoardFile() });
  plugin.addCommand({ id: "workbench-note", name: t("工作台：刷新总览（看板 / 记忆 / 规划）"), callback: () => plugin.refreshWorkbenchNote() });
  plugin.addCommand({ id: "memory-board-open", name: t("记忆：打开记忆看板（按状态分列，可拖拽）"), callback: () => plugin.openMemoryBoard() });
  plugin.addCommand({ id: "memory-graph-open", name: t("打开记忆图谱"), callback: () => plugin.openMemoryGraph() });
  plugin.addCommand({ id: "payload-archive", name: t("派发载荷：归档 30 天前的旧文件"), callback: () => plugin.archivePayloads() });
  plugin.addCommand({ id: "payload-edited", name: t("派发载荷：列出被改过的载荷"), callback: () => plugin.listEditedPayloads() });
  plugin.addCommand({ id: "draft-delegation", name: t("委派：先生成草稿（不发送，看完再点委派）"), callback: () => plugin.makeDispatchDraft() });
  plugin.addCommand({ id: "stage-task-todo4ai", name: t("委派：将当前任务加入待派发队列（标为 todo4AI，暂不发送）"), editorCallback: () => plugin.stageActiveEditorTask?.() });
  plugin.addCommand({ id: "dispatch-next-staged", name: t("委派：发送待派发队列的下一条任务"), callback: () => plugin.dispatchNextStaged?.() });
  plugin.addCommand({ id: "dispatch-all-staged", name: t("委派：批量派发全部待派发任务（预览后并发派出）"), callback: () => plugin.openBatchStagedModal?.() });
  plugin.addCommand({ id: "skills-refresh", name: t("技能：刷新技能卡（外部 Skill → 库内笔记）"), callback: () => plugin.refreshSkillCards() });
  plugin.addCommand({ id: "import-nautilus", name: t("导入螺旋日程的历史用量"), callback: () => plugin.importNautilus(true) });
  if (!hostManagesPluginUpdates(plugin.app)) {
    plugin.addCommand({ id: "check-update", name: t("检查 Agent Deck 更新"), callback: () => plugin.checkForUpdates({ manual: true }) });
  }
  plugin.addCommand({ id: "clean-jobs", name: t("清理已结束的委派记录"), callback: () => plugin.cleanJobs() });
  plugin.addCommand({ id: "export-diagnostics", name: t("导出脱敏诊断报告（Trace / 版本 / 熔断状态）"), callback: () => plugin.exportDiagnostics() });
  plugin.addCommand({ id: "security-audit-replay", name: t("安全：回放最近 30 天会话的工具调用并生成审计报告"), callback: () => plugin.runSecurityAuditReport() });
  plugin.addCommand({ id: "security-audit-replay-7d", name: t("安全：快速回放最近 7 天会话并生成审计报告"), callback: () => plugin.runSecurityAuditReport({ days: 7, overrideDays: true }) });
  plugin.addCommand({ id: "open-welcome-showcase", name: t("打开 1.10.0 新功能示例笔记"), callback: () => plugin.openWelcomeShowcase() });
}

export function registerPluginProtocol(plugin) {
  plugin.registerObsidianProtocolHandler("agent-deck", async (params) => {
    if (params && params.do === "scan") return plugin.scanNow();
    if (params && params.do === "log") return plugin.logNowWithMarkerGuard();
    // 菜单栏里点命令行会话：交回插件，在终端里接着聊
    if (params && params.do === "open" && params.sid) { const m = plugin.usage.meta.get(params.sid) || {}; return plugin.openSession(params.agent || m.agent || "claude", params.sid, m.app || params.app || "", m); }
    if (params && params.do === "hide") {
      plugin.settings.showMenuBar = false;
      await plugin.saveSettings();
      plugin.menubar?.stop();
      plugin.settingTab?.mbSwitch?.setOn(false);
      plugin.notice(t("已隐藏 macOS 菜单栏；可在 Agent Deck → 记录 里重新打开"), 8000);
      return;
    }
    if (params && params.do === "review") return plugin.activateDashboard();
    return plugin.activateView();
  });
}
