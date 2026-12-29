import { MarkdownView } from "obsidian";
import { hostManagesPluginUpdates, isDesktopHost } from "../host/host-bridge.js";
import { blockAt } from "../delegation/payload.js";
import { RECORD_MENU_SECTION as RECORD_SECTION, createRecordMenuSection } from "../ui/record-views/record-menu.js";
import * as J from "../journal/index.js";
import { t } from "../i18n.js";
import { selectedTaskLines, openBatchStatusMenu, populateBatchStatusMenu } from "../ui/keyword/task-status.js";
import { jumpBackToBoard } from "../ui/project-board/project-board-chrome.js";
import { activeJob } from "../delegation/workflow.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function registerPluginMenus(plugin) {
  if (typeof resolveKernelContext(plugin).host.app.workspace?.on !== "function") return;
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.workspace.on("editor-menu", (menu, editor) => {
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
    // AI 记录与次级操作收进「更多 Agent Deck 操作」子菜单，一级只留高频入口。
    const canSection = createRecordMenuSection(menu);
    const addRecordItem = (build) => {
      menu.addItem((item) => {
        if (canSection && typeof item.setSection === "function") item.setSection(RECORD_SECTION);
        return build(item);
      });
    };
    const activePath = resolveKernelContext(plugin).host.app.workspace.getActiveFile()?.path || "";
    const needsLines = Boolean(activePath && (canDelegateCursor || isRecord));
    const lines = needsLines ? editor.getValue().split("\n") : null;
    const parentLine = isRecord && lines ? resolveKernelContext(plugin).delegation.parentTimelineLine(lines, cursorLine) : -1;
    const session = isRecord && lines && parentLine >= 0 ? resolveKernelContext(plugin).delegation.recordSessionAt(lines, parentLine) : null;
    const skipViewSids = session?.sid ? new Set([session.sid]) : null;
    if (canDelegateCursor && activePath) resolveKernelContext(plugin).delegation.addDelegateMenuItems(menu, activePath, cursorLine, addRecordItem, { lines, editor, skipViewSids });
    if (isRecord && session) addRecordItem((item) => item.setTitle(t("查看这一轮的原会话")).onClick(() => resolveKernelContext(plugin).delegation.openConversation(session)));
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
    const canHandoff = Boolean(activePath && (J.LIST_RE.test(cursorRaw) || Boolean(J.kwLine(cursorRaw)?.kw)));
    const hasMoreItems = Boolean(canPinCursor || canHandoff || isRecord || selected.length);
    if (hasMoreItems) {
      const populateMore = (target) => {
        if (canPinCursor) {
          const pinned = J.hasPinMarker(cursorRaw);
          target.addItem((item) =>
            item
              .setTitle(pinned ? t("取消 Pin（恢复常规折叠）") : t("Pin 为关键记录（折叠不隐藏 · Dreaming 优先）"))
              .onClick(() => {
                const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
                if (file) resolveKernelContext(plugin).delegation.toggleRecordPin(file.path, cursorLine, { editor });
              }),
          );
        }
        if (canHandoff) {
          target.addItem((item) => item.setTitle(t("复制交接包（粘贴到任意客户端）")).setIcon("clipboard-copy").onClick(() => resolveKernelContext(plugin).delegation.copyTaskHandoffPack(activePath, cursorLine, { editor })));
          target.addItem((item) => item.setTitle(t("插入交接记录（自动预填）")).setIcon("repeat").onClick(() => resolveKernelContext(plugin).delegation.insertTaskHandoffTemplate(activePath, cursorLine, { editor })));
        }
        if (isRecord) {
          target.addItem((item) => {
            item.setTitle(t("复制这一轮"));
            if (typeof item.setSubmenu === "function") {
              const sub = item.setSubmenu();
              sub.addItem((entry) => entry.setTitle(t("复制任务与结论")).onClick(() => resolveKernelContext(plugin).delegation.copyRecordLine(cursorRaw, "all")));
              sub.addItem((entry) => entry.setTitle(t("只复制结论")).onClick(() => resolveKernelContext(plugin).delegation.copyRecordLine(cursorRaw, "conclusion")));
            } else {
              item.onClick(() => resolveKernelContext(plugin).delegation.copyRecordLine(cursorRaw, "all"));
            }
          });
          if (parentLine >= 0) {
            target.addItem((item) => item.setTitle(t("跳到母任务")).onClick(() => {
              editor.setCursor({ line: parentLine, ch: 0 });
              editor.scrollIntoView({ from: { line: parentLine, ch: 0 }, to: { line: parentLine, ch: 0 } }, true);
            }));
          }
          target.addItem((item) => {
            item.setTitle(t("删除这一轮记录…"));
            const remove = () => resolveKernelContext(plugin).delegation.deleteRecordBlock(editor, cursorLine);
            if (typeof item.setSubmenu === "function") {
              const sub = item.setSubmenu();
              sub.addItem((entry) => entry.setTitle(t("确认删除这一轮记录")).onClick(remove));
              sub.addItem((entry) => entry.setTitle(t("取消")));
            } else {
              item.onClick(remove);
            }
          });
        }
        if (selected.length) {
          target.addItem((item) =>
            item.setTitle(t("合并成组（Group rows）")).setIcon("folder-plus").onClick(() => resolveKernelContext(plugin).journal.groupRows(cm)),
          );
        }
      };
      addRecordItem((item) => {
        item.setTitle(t("更多 Agent Deck 操作"));
        if (typeof item.setSubmenu === "function") {
          populateMore(item.setSubmenu());
        } else {
          populateMore(menu);
        }
      });
    }
  }));
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.workspace.on("file-menu", (menu, file) => {
    if (!file?.path || file.path.startsWith(`${resolveKernelContext(plugin).memory.dreaming.dir}/`)) return;
    const isMd = /\.(?:md|json)$/i.test(file.path);
    const isFolder = Array.isArray(file.children);
    if (!isMd && !isFolder) return;
    menu.addItem((item) =>
      item
        .setTitle(t("导入到 Agent Deck 记忆库…"))
        .setIcon("import")
        .onClick(() => resolveKernelContext(plugin).memory.importVaultTargetToMemory(file)),
    );
  }));
}

export function registerPluginCommands(plugin) {
  resolveKernelContext(plugin).host.addCommand({ id: "quick-capture-thought", name: t("快速记录到今日日记 / 添加待派发任务（不切笔记）"), callback: () => resolveKernelContext(plugin).delegation.openQuickCaptureModal?.() });
  resolveKernelContext(plugin).host.addCommand({ id: "open-dashboard", name: t("打开 Agent Deck 面板"), callback: () => resolveKernelContext(plugin).ui.activateView() });
  resolveKernelContext(plugin).host.addCommand({ id: "open-project-task-board", name: t("打开项目任务看板"), callback: () => resolveKernelContext(plugin).ui.openProjectTaskBoard() });
  resolveKernelContext(plugin).host.addCommand({ id: "return-to-project-task-board", name: t("返回上次项目任务看板"), callback: () => void jumpBackToBoard(plugin) });
  resolveKernelContext(plugin).host.addCommand({
    id: "open-project-workbench",
    name: t("打开项目协作工作台：小队编排与拆解派发"),
    callback: () => {
      const view = resolveKernelContext(plugin).host.app.workspace.getActiveViewOfType(MarkdownView);
      const line = view?.file && (!view.getMode || view.getMode() === "source") ? view.editor.getCursor().line : -1;
      resolveKernelContext(plugin).journal.openProjectWorkbench(view?.file && line >= 0 && blockAt(view.editor.getValue().split("\n"), line) ? { path: view.file.path, line } : {});
    },
  });
  resolveKernelContext(plugin).host.addCommand({
    id: "toggle-task-board",
    name: t("当前任务：切换分形看板 / 大纲视图"),
    editorCallback: (editor, view) => resolveKernelContext(plugin).journal.toggleTaskBoardAt(editor, view),
  });
  resolveKernelContext(plugin).host.addCommand({
    id: "go-to-ancestor",
    name: t("跳到母块（连按一层层往上）"),
    hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowUp" }],
    editorCallback: (editor) => editor.cm && resolveKernelContext(plugin).journal.goToAncestor(editor.cm, false),
  });
  resolveKernelContext(plugin).host.addCommand({
    id: "go-to-top-ancestor",
    name: t("跳到最上一级的顶格母块"),
    hotkeys: [{ modifiers: ["Mod", "Alt", "Shift"], key: "ArrowUp" }],
    editorCallback: (editor) => editor.cm && resolveKernelContext(plugin).journal.goToAncestor(editor.cm, true),
  });
  resolveKernelContext(plugin).host.addCommand({
    id: "group-rows",
    name: t("合并成组（Group rows：选中块降一级并新建母块）"),
    hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowDown" }],
    editorCallback: (editor) => editor.cm && resolveKernelContext(plugin).journal.groupRows(editor.cm),
  });
  resolveKernelContext(plugin).host.addCommand({
    id: "batch-task-status",
    name: t("批量调整选中块的任务状态…"),
    editorCallback: (editor) => resolveKernelContext(plugin).journal.openBatchStatusAt(editor),
  });
  resolveKernelContext(plugin).host.addCommand({ id: "open-review", name: t("打开 Agent Deck 回顾 Dashboard"), checkCallback: (checking) => {
    if (resolveKernelContext(plugin).host.settings.experimentalDashboard === false) return false;
    if (!checking) resolveKernelContext(plugin).ui.activateDashboard();
    return true;
  } });
  if (process.platform === "darwin" && !isDesktopHost(resolveKernelContext(plugin).host.app)) {
    resolveKernelContext(plugin).host.addCommand({
      id: "open-menubar-panel",
      name: t("打开 macOS 菜单栏面板"),
      callback: async () => {
        if (resolveKernelContext(plugin).host.settings.showMenuBar === false) {
          resolveKernelContext(plugin).host.settings.showMenuBar = true;
          await resolveKernelContext(plugin).host.saveSettings();
          resolveKernelContext(plugin).ui.settingTab?.mbSwitch?.setOn(true);
        }
        await resolveKernelContext(plugin).ui.menubar.start();
        const started = Date.now();
        const wait = setInterval(() => {
          if (resolveKernelContext(plugin).ui.menubar.isAlive() || Date.now() - started > 15000) {
            clearInterval(wait);
            resolveKernelContext(plugin).ui.menubar.show();
          }
        }, 300);
      },
    });
  }
  resolveKernelContext(plugin).host.addCommand({ id: "open-settings", name: t("打开 Agent Deck 设置"), callback: () => resolveKernelContext(plugin).ui.openSettings() });
  resolveKernelContext(plugin).host.addCommand({ id: "open-models", name: t("打开 Agent Deck 的管理模型设置"), callback: () => resolveKernelContext(plugin).ui.openSettings("models") });
  resolveKernelContext(plugin).host.addCommand({ id: "delegate-line", name: t("委派当前任务 / 打开任务操作"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "D" }], editorCallback: (editor, view) => {
    if (view.file) resolveKernelContext(plugin).delegation.gripSend({ path: view.file.path, line: editor.getCursor().line, lineText: editor.getLine(editor.getCursor().line) });
  } });
  resolveKernelContext(plugin).host.addCommand({ id: "task-actions-line", name: t("当前任务：续聊、停止、重新委派"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "A" }], editorCallback: (editor, view) => { if (view.file) resolveKernelContext(plugin).delegation.taskActions(view.file.path, editor.getCursor().line); } });
  resolveKernelContext(plugin).host.addCommand({ id: "insert-task-handoff", name: t("当前任务：插入交接记录模板（产物 / 验证 / 待办）"), editorCallback: (editor, view) => { if (view.file) resolveKernelContext(plugin).delegation.insertTaskHandoffTemplate(view.file.path, editor.getCursor().line, { editor }); } });
  resolveKernelContext(plugin).host.addCommand({ id: "copy-task-handoff", name: t("当前任务：复制交接包（粘贴到任意客户端 / 网页）"), editorCallback: (editor, view) => { if (view.file) resolveKernelContext(plugin).delegation.copyTaskHandoffPack(view.file.path, editor.getCursor().line, { editor }); } });
  resolveKernelContext(plugin).host.addCommand({ id: "apply-task-handoff-proposals", name: t("当前任务：导入待审交接提案"), editorCallback: (editor, view) => { if (view.file) resolveKernelContext(plugin).delegation.applyTaskHandoffProposals(view.file.path, editor.getCursor().line); } });
  resolveKernelContext(plugin).host.addCommand({ id: "reply-question", name: t("回复当前任务的提问（写回 ✍️ 答）"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "R" }], editorCallback: (editor, view) => { if (view?.file) resolveKernelContext(plugin).delegation.replyToQuestion(view.file.path, editor); } });
  resolveKernelContext(plugin).host.addCommand({ id: "reply-question-line", name: t("在提问下补一行「✍️ 答」（直接手写）"), editorCallback: (editor) => resolveKernelContext(plugin).delegation.insertReplySlot(editor) });
  resolveKernelContext(plugin).host.addCommand({ id: "send-handwritten-reply", name: t("发送当前任务已写的回答并继续"), editorCallback: (editor, view) => { if (view?.file) resolveKernelContext(plugin).delegation.submitWrittenReply(view.file.path, editor); } });
  resolveKernelContext(plugin).host.addCommand({ id: "reply-inbox-open", name: t("打开回复信箱（非模态，不抢焦点）"), callback: () => resolveKernelContext(plugin).delegation.openReplyInbox({ focus: true }) });
  resolveKernelContext(plugin).host.addCommand({ id: "reply-anchor-thread", name: t("给这一块的问答补块号（老数据，可被双链引用）"), editorCallback: (editor, view) => { if (view?.file) resolveKernelContext(plugin).delegation.anchorThread(view.file.path, editor); } });
  resolveKernelContext(plugin).host.addCommand({ id: "next-attention", name: t("处理下一条需要授权或确认的会话"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "N" }], callback: () => {
    const alerts = [...resolveKernelContext(plugin).tracking.attentionAlerts.values()];
    const alert = alerts.find((a) => !a.ambient) || alerts[0];
    if (alert) alert.open(); else resolveKernelContext(plugin).host.notice(t("目前没有需要授权或确认的会话"));
  } });
  resolveKernelContext(plugin).host.addCommand({ id: "conversation-line", name: t("查看当前任务的对话、续聊与归档"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "C" }], editorCallback: (editor, view) => resolveKernelContext(plugin).delegation.conversationForEditor(editor, view) });
  resolveKernelContext(plugin).host.addCommand({ id: "open-session-line", name: t("打开光标这一行绑定的会话"), editorCallback: (editor, view) => resolveKernelContext(plugin).journal.openSessionForEditor(editor, view) });
  resolveKernelContext(plugin).host.addCommand({ id: "merge-task-line", name: t("把当前任务条目与笔记里另一条绑定/合并"), editorCallback: (editor, view) => resolveKernelContext(plugin).delegation.openMergeTaskForEditor(editor, view) });
  resolveKernelContext(plugin).host.addCommand({ id: "stop-task-line", name: t("停止当前任务的执行"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "X" }], editorCallback: (editor, view) => {
    const job = view.file && resolveKernelContext(plugin).delegation.jobAtLine(view.file.path, editor.getCursor().line, editor.getLine(editor.getCursor().line));
    if (job && activeJob(job)) resolveKernelContext(plugin).journal.cancelJob(job.id); else resolveKernelContext(plugin).host.notice(t("当前任务没有可停止的执行"));
  } });
  resolveKernelContext(plugin).host.addCommand({ id: "scan-now", name: t("重新扫描本机会话并整理今天的日记"), callback: () => resolveKernelContext(plugin).tracking.rescanAndLog() });
  resolveKernelContext(plugin).host.addCommand({ id: "redetect-harnesses", name: t("重新检测本机已安装的 Harness"), callback: () => resolveKernelContext(plugin).tracking.redetectHarnesses() });
  resolveKernelContext(plugin).host.addCommand({ id: "jump-running-project", name: t("跳转到日记正在做的区域"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "J" }], callback: () => resolveKernelContext(plugin).journal.jumpRunningProject() });
  resolveKernelContext(plugin).host.addCommand({
    id: "done-and-archive-top",
    name: t("标记 DONE 并归档到「已完成」区"),
    hotkeys: [{ modifiers: ["Mod", "Shift"], key: "D" }],
    editorCallback: (editor, view) => resolveKernelContext(plugin).journal.markDoneAndArchive(editor, view),
  });
  resolveKernelContext(plugin).host.addCommand({ id: "group-active-journal", name: t("当前日记：整理日志版面"), hotkeys: [{ modifiers: ["Ctrl", "Alt"], key: "L" }], callback: () => resolveKernelContext(plugin).journal.organizeJournal() });
  resolveKernelContext(plugin).host.addCommand({
    id: "toggle-pin-record",
    name: t("Pin / 取消 Pin 当前关键记录（折叠保留 · Dreaming 优先）"),
    editorCallback: (editor, view) => {
      if (!view?.file) return;
      const line = editor.getCursor().line;
      const raw = editor.getLine(line) || "";
      if (!J.CONTEXT_RECORD_RE.test(raw) && !/^\s*(?:[-*+]|\d+[.)])\s+(?:TODO|todo)\s+🤖\s/.test(raw) && !J.kwLine(raw)?.kw) {
        return resolveKernelContext(plugin).host.notice(t("请把光标放在要 Pin 的 AI 记录或任务行上"));
      }
      resolveKernelContext(plugin).delegation.toggleRecordPin(view.file.path, line, { editor });
    },
  });
  resolveKernelContext(plugin).host.addCommand({ id: "group-done-journal", name: t("当前日记：归档已完成的日志到…"), callback: () => resolveKernelContext(plugin).journal.archiveCompletedJournal() });
  resolveKernelContext(plugin).host.addCommand({ id: "log-journal", name: t("整理 Agent 会话进今天的日记"), callback: () => resolveKernelContext(plugin).journal.logNowWithMarkerGuard() });
  resolveKernelContext(plugin).host.addCommand({ id: "dream-now", name: t("Dreaming：整理 AI 记录与用户日志为长期记忆"), callback: () => resolveKernelContext(plugin).memory.dreaming.run(true, { drain: true }) });
  resolveKernelContext(plugin).host.addCommand({ id: "dream-share", name: t("Dreaming：同步共享长期记忆"), callback: () => resolveKernelContext(plugin).memory.dreaming.sharing.sync() });
  resolveKernelContext(plugin).host.addCommand({ id: "dream-export", name: t("Dreaming：导出长期记忆 Markdown 副本"), callback: () => resolveKernelContext(plugin).memory.dreaming.exportMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-migrate", name: t("记忆：把长期记忆迁移到记忆库（每条一个文件）"), callback: () => resolveKernelContext(plugin).memory.migrateMemoryToFiles() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-confirm", name: t("记忆：确认当前这条记忆"), callback: () => resolveKernelContext(plugin).memory.markMemory("有效") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-reject", name: t("记忆：拒绝当前这条记忆"), callback: () => resolveKernelContext(plugin).memory.markMemory("已拒绝") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-share-mark", name: t("记忆：将当前记忆设为可共享（scope: shared）"), callback: () => resolveKernelContext(plugin).memory.setCurrentMemoryScope("shared") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-share-revoke", name: t("记忆：撤销当前记忆的共享（改回 private）"), callback: () => resolveKernelContext(plugin).memory.setCurrentMemoryScope("private") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-share-project", name: t("记忆：按项目批量共享 / 撤销共享…"), callback: () => resolveKernelContext(plugin).memory.openProjectShareModal() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-share-preview", name: t("记忆：发布共享记忆（预览）"), callback: () => resolveKernelContext(plugin).memory.previewPublishSharedMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-audit", name: t("记忆：体检（来源 / 待审 / 重复）"), callback: () => resolveKernelContext(plugin).memory.auditMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-reanchor", name: t("记忆：按原文重新锚定来源（修正行号 / 升级块号）"), callback: () => resolveKernelContext(plugin).memory.reanchorMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-anchor-source", name: t("记忆：给被提炼的原文加块号（可从原笔记跳回记忆）"), callback: () => resolveKernelContext(plugin).memory.anchorSourceLines() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-backlink-source", name: t("记忆：在原文列表项下加回链（原文 ↔ 记忆 双向）"), callback: () => resolveKernelContext(plugin).memory.backlinkSourceLines() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-review", name: t("记忆：逐条审阅（下拉框选状态）"), callback: () => resolveKernelContext(plugin).memory.reviewMemories() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-import", name: t("记忆：从 Markdown / JSON 导入到记忆库…"), callback: () => resolveKernelContext(plugin).memory.openMemoryImport() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-create", name: t("记忆：新建一条记忆"), callback: () => resolveKernelContext(plugin).memory.openMemoryCreate() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-delete", name: t("记忆：删除当前这条记忆"), callback: () => resolveKernelContext(plugin).memory.deleteCurrentMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-consolidate", name: t("记忆：巩固去重与冲突整理（Sleep-Time）"), callback: () => resolveKernelContext(plugin).memory.consolidateMemories() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-backfill-okf", name: t("记忆：补齐已有记忆的 OKF 元信息（0 Token）"), callback: () => resolveKernelContext(plugin).memory.backfillMemoryOkf() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-graph-upgrade", name: t("记忆：一键升级图谱边与短命题文件名（0 Token）"), callback: () => resolveKernelContext(plugin).memory.backfillMemoryOkf({ renameShort: true }) });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-graph-preset", name: t("记忆：应用推荐关系图谱配色与过滤预设"), callback: () => resolveKernelContext(plugin).memory.applyMemoryGraphPreset("kind") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-graph-preset-trust", name: t("记忆：应用关系图谱 OKF 信任度热力预设"), callback: () => resolveKernelContext(plugin).memory.applyMemoryGraphPreset("trust") });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-archive-deprecated", name: t("记忆：归档超期失效记忆到 archive/"), callback: () => resolveKernelContext(plugin).memory.archiveDeprecatedMemories() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-restore-archived", name: t("记忆：恢复当前这条已归档记忆"), callback: () => resolveKernelContext(plugin).memory.restoreCurrentArchivedMemory() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-polish-titles", name: t("记忆：用模型润色图谱短命题文件名"), callback: () => resolveKernelContext(plugin).memory.polishMemoryShortTitles() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-rules", name: t("记忆：编辑 Dreaming 提取规则"), callback: () => resolveKernelContext(plugin).memory.openMemoryRules() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-profile", name: t("记忆：查看 / 刷新常驻画像（常驻画像.md）"), callback: () => resolveKernelContext(plugin).memory.openMemoryProfile() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-copy-mcp", name: t("记忆：复制外部 Agent MCP 接入配置"), callback: () => resolveKernelContext(plugin).memory.copyMcpConfig("json", { allowWrite: Boolean(resolveKernelContext(plugin).host.settings?.dream?.mcp?.allowWrite) }) });
  resolveKernelContext(plugin).host.addCommand({ id: "plan-task", name: t("规划：把当前这一条拆成 task.md（自带看板结构）"), callback: () => resolveKernelContext(plugin).memory.planTask() });
  resolveKernelContext(plugin).host.addCommand({ id: "board-file-toggle", name: t("看板：把当前笔记设为 / 取消看板文件"), callback: () => resolveKernelContext(plugin).memory.toggleBoardFile() });
  resolveKernelContext(plugin).host.addCommand({ id: "workbench-note", name: t("工作台：刷新总览（看板 / 记忆 / 规划）"), callback: () => resolveKernelContext(plugin).memory.refreshWorkbenchNote() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-board-open", name: t("记忆：打开记忆看板（按状态分列，可拖拽）"), callback: () => resolveKernelContext(plugin).memory.openMemoryBoard() });
  resolveKernelContext(plugin).host.addCommand({ id: "memory-graph-open", name: t("打开记忆图谱"), callback: () => resolveKernelContext(plugin).memory.openMemoryGraph() });
  resolveKernelContext(plugin).host.addCommand({ id: "payload-archive", name: t("派发载荷：归档 30 天前的旧文件"), callback: () => resolveKernelContext(plugin).memory.archivePayloads() });
  resolveKernelContext(plugin).host.addCommand({ id: "payload-edited", name: t("派发载荷：列出被改过的载荷"), callback: () => resolveKernelContext(plugin).memory.listEditedPayloads() });
  resolveKernelContext(plugin).host.addCommand({ id: "draft-delegation", name: t("委派：先生成草稿（不发送，看完再点委派）"), callback: () => resolveKernelContext(plugin).memory.makeDispatchDraft() });
  resolveKernelContext(plugin).host.addCommand({ id: "stage-task-todo4ai", name: t("委派：将当前任务加入待派发队列（暂不发送）"), editorCallback: () => resolveKernelContext(plugin).delegation.stageActiveEditorTask?.() });
  resolveKernelContext(plugin).host.addCommand({ id: "dispatch-next-staged", name: t("委派：发送待派发队列的下一条任务"), callback: () => resolveKernelContext(plugin).delegation.dispatchNextStaged?.() });
  resolveKernelContext(plugin).host.addCommand({ id: "dispatch-all-staged", name: t("委派：批量派发全部待派发任务（预览后并发派出）"), callback: () => resolveKernelContext(plugin).delegation.openBatchStagedModal?.() });
  resolveKernelContext(plugin).host.addCommand({ id: "skills-refresh", name: t("技能：刷新技能卡（外部 Skill → 库内笔记）"), callback: () => resolveKernelContext(plugin).memory.refreshSkillCards() });
  resolveKernelContext(plugin).host.addCommand({ id: "import-nautilus", name: t("导入螺旋日程的历史用量"), callback: () => resolveKernelContext(plugin).tracking.importNautilus(true) });
  if (!hostManagesPluginUpdates(resolveKernelContext(plugin).host.app)) {
    resolveKernelContext(plugin).host.addCommand({ id: "check-update", name: t("检查 Agent Deck 更新"), callback: () => resolveKernelContext(plugin).ui.checkForUpdates({ manual: true }) });
  }
  resolveKernelContext(plugin).host.addCommand({ id: "clean-jobs", name: t("清理已结束的委派记录"), callback: () => resolveKernelContext(plugin).tracking.cleanJobs() });
  resolveKernelContext(plugin).host.addCommand({ id: "export-diagnostics", name: t("导出脱敏诊断报告（Trace / 版本 / 熔断状态）"), callback: () => resolveKernelContext(plugin).ui.exportDiagnostics() });
  resolveKernelContext(plugin).host.addCommand({ id: "security-audit-replay", name: t("安全：回放最近 30 天会话的工具调用并生成审计报告"), callback: () => resolveKernelContext(plugin).ui.runSecurityAuditReport() });
  resolveKernelContext(plugin).host.addCommand({ id: "security-audit-replay-7d", name: t("安全：快速回放最近 7 天会话并生成审计报告"), callback: () => resolveKernelContext(plugin).ui.runSecurityAuditReport({ days: 7, overrideDays: true }) });
  resolveKernelContext(plugin).host.addCommand({ id: "open-starter-guide", name: t("打开新手上手指南"), callback: () => resolveKernelContext(plugin).ui.openStarterGuide() });
  resolveKernelContext(plugin).host.addCommand({ id: "open-welcome-showcase", name: t("打开 1.10.0 新功能示例笔记"), callback: () => resolveKernelContext(plugin).ui.openWelcomeShowcase() });
}

export function registerPluginProtocol(plugin) {
  resolveKernelContext(plugin).host.registerObsidianProtocolHandler("agent-deck", async (params) => {
    if (params && params.do === "scan") return resolveKernelContext(plugin).tracking.scanNow();
    if (params && params.do === "log") return resolveKernelContext(plugin).journal.logNowWithMarkerGuard();
    // 菜单栏里点命令行会话：交回插件，在终端里接着聊
    if (params && params.do === "open" && params.sid) { const m = resolveKernelContext(plugin).tracking.usage.meta.get(params.sid) || {}; return resolveKernelContext(plugin).delegation.openSession(params.agent || m.agent || "claude", params.sid, m.app || params.app || "", m); }
    if (params && params.do === "hide") {
      resolveKernelContext(plugin).host.settings.showMenuBar = false;
      await resolveKernelContext(plugin).host.saveSettings();
      resolveKernelContext(plugin).ui.menubar?.stop();
      resolveKernelContext(plugin).ui.settingTab?.mbSwitch?.setOn(false);
      resolveKernelContext(plugin).host.notice(t("已隐藏 macOS 菜单栏；可在 Agent Deck → 记录 里重新打开"), 8000);
      return;
    }
    if (params && params.do === "review") return resolveKernelContext(plugin).ui.activateDashboard();
    return resolveKernelContext(plugin).ui.activateView();
  });
}
