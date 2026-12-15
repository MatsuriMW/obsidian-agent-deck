// Workbench card actions: context menu, multi-select bulk bar, batch dispatch, AI prompts, and card handlers.
import { Menu, Modal, Notice } from "obsidian";
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { MAX_PINNED_ITEMS, cleanDisplayTaskTitle } from "../../project-attention-model.js";
import { formatEstimateMinutes, parseInlineEstimateMinutes } from "../../project-task-model.js";
import { openKeywordStatusMenu, populateKeywordStatusMenu } from "../keyword/task-status.js";
import { enableMenuSafeTriangle, focusLater, renderModalHead } from "../ui-primitives.js";
import { canOpenClient } from "../../workflow.js";

const BOARD_CARD_MIME = "application/x-agent-deck-project-task";

export const GRILL_ME_SUFFIX = "请先针对当前任务的关键假设、边界条件和实现细节逐个追问我（grill-me），每次只问 1 个核心问题，等我全部确认澄清后再给出最终执行方案。";
export const ARTICULATE_SUFFIX = "请基于当前卡片内容帮我做结构化拓展与清晰表达（articulate）：拆解背景动机、可执行子步骤、潜在风险与验收标准，直接整理为清晰的 Markdown 要点。";

class CardTextPromptModal extends Modal {
  constructor(app, { title, label, placeholder = "", value = "", onSubmit }) {
    super(app);
    Object.assign(this, { promptTitle: title, label, placeholder, value, onSubmit });
  }
  onOpen() {
    const el = this.contentEl;
    el.addClass("ad-modal");
    renderModalHead(el, { title: this.promptTitle });
    const form = el.createDiv({ cls: "ad-form" });
    const field = form.createDiv({ cls: "ad-field" });
    field.createDiv({ cls: "ad-field__label", text: this.label });
    const input = field.createEl("input", {
      cls: "ad-input",
      attr: { type: "text", placeholder: this.placeholder },
    });
    input.value = this.value || "";
    const err = el.createDiv({ cls: "ad-muted" });
    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const cancel = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const save = foot.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("确定"), attr: { type: "button" } });
    const submit = async () => {
      const msg = await this.onSubmit?.(input.value.trim());
      if (msg) err.textContent = msg;
      else this.close();
    };
    save.onclick = () => void submit();
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submit(); }
    };
    focusLater(input);
    input.select?.();
  }
  onClose() { this.contentEl.empty(); }
}

/**
 * Trigger `grill-me` or `articulate` on a board card: continue the bound session when resumable,
 * or open DelegateOptionsModal for fresh note delegation otherwise.
 */
export function triggerCardAiPrompt(plugin, task, mode = "grill-me") {
  if (!task) return false;
  const suffix = mode === "articulate" ? ARTICULATE_SUFFIX : GRILL_ME_SUFFIX;
  const del = resolveKernelContext(plugin).delegation;
  if (task.session && typeof del?.canContinueSession === "function" && del.canContinueSession(task.session) && typeof del?.openFollowUp === "function") {
    del.openFollowUp(task.session, {
      path: task.sourcePath || "",
      line: Number.isInteger(task.line) ? task.line : -1,
      blockId: task.blockId || "",
      title: task.title || "",
      initialPrompt: suffix,
    });
    return true;
  }
  if (task.kind === "session" || !task.sourcePath) return false;
  if (typeof del?.openDelegateModal === "function") {
    del.openDelegateModal(task.sourcePath, task.line, { promptSuffix: suffix });
    return true;
  }
  new Notice(t("当前环境不支持派发 AI 对话"));
  return false;
}

/**
 * Render the multi-select bulk bar above the board stage when cards are checked/selected.
 */
export function renderBoardBulkBar(host, selectedTasks = [], {
  onBatchDispatch,
  onBatchStatus,
  onPinSelected,
  onClear,
} = {}) {
  if (!host) return;
  const count = Array.isArray(selectedTasks) ? selectedTasks.length : 0;
  host.hidden = count === 0;
  host.empty?.();
  if (!count) return;
  const noteTasks = selectedTasks.filter((item) => item && item.kind !== "session" && !item.conflict && item.sourcePath);
  host.createSpan({ cls: "ad-ptb-bulk__count", text: t("已选 {n} 项", { n: count }) });
  const dispatchBtn = host.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-ptb-bulk__dispatch",
    text: t("批量派发 ({n})", { n: noteTasks.length }),
    attr: { type: "button" },
  });
  dispatchBtn.disabled = !noteTasks.length;
  dispatchBtn.addEventListener("click", () => onBatchDispatch?.(noteTasks));

  const statusBtn = host.createEl("button", {
    cls: "ad-btn ad-btn--xs",
    text: t("批量改状态"),
    attr: { type: "button" },
  });
  statusBtn.disabled = !noteTasks.length;
  statusBtn.addEventListener("click", (e) => onBatchStatus?.(noteTasks, e));

  const pinBtn = host.createEl("button", {
    cls: "ad-btn ad-btn--xs",
    text: t("置顶所选"),
    attr: { type: "button" },
  });
  pinBtn.addEventListener("click", () => onPinSelected?.(selectedTasks));

  const clearBtn = host.createEl("button", {
    cls: "ad-btn ad-btn--xs",
    text: t("清空选择"),
    attr: { type: "button" },
  });
  clearBtn.addEventListener("click", () => onClear?.());
}

/**
 * Unified right-click context menu for every workbench card.
 */
export function openBoardCardContextMenu(event, card, board) {
  const task = card?._task;
  if (!task || !board) return;
  event?.preventDefault?.();
  event?.stopPropagation?.();
  const app = board.app;
  const pb = board._boardSettings?.() || {};
  const meta = pb.cardMeta?.[task.key] || {};
  const isPinned = (pb.pinnedTasks || []).includes(task.key);
  const isNoteTask = task.kind !== "session" && !task.conflict;
  const menu = new Menu();
  menu.setUseNativeMenu?.(false);
  enableMenuSafeTriangle(menu);

  menu.addItem((it) => it.setTitle(truncate(cleanDisplayTaskTitle(task.title, { projectName: task.projectName }) || task.title, 36)).setDisabled(true));
  menu.addSeparator();

  if (isNoteTask || task.kind === "session") {
    menu.addItem((it) => {
      it.setTitle(isNoteTask ? t("修改任务状态") : t("记入任务")).setIcon(isNoteTask ? "check-square" : "list-plus");
      const pos = { x: event?.clientX ?? 120, y: event?.clientY ?? 120 };
      const curKw = isNoteTask ? task.kw : "";
      const choose = (kw) => { if (kw) void board._commitStatus(card, kw, { undoable: true }); };
      const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
      if (sub) {
        populateKeywordStatusMenu(sub, board.plugin, {
          currentKeyword: curKw,
          includeAutoFollow: false,
          position: pos,
          onChoose: choose,
        });
      } else {
        it.onClick(() => openKeywordStatusMenu(board.plugin, {
          currentKeyword: curKw,
          includeAutoFollow: false,
          position: pos,
          onChoose: choose,
        }));
      }
    });
  }

  if (isNoteTask) {
    menu.addItem((it) => {
      it.setTitle(t("设置优先级")).setIcon("flag");
      const populate = (sub) => {
        for (const [val, label] of [["A", "A (P0)"], ["B", "B (P1)"], ["C", "C (P2)"], ["", t("无优先级")]]) {
          sub.addItem((entry) => entry.setTitle(label).setChecked?.((task.priority || "").replace("P0", "A").replace("P1", "B").replace("P2", "C") === val).onClick(() => void board._setCardPriority(task, val)));
        }
      };
      const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
      if (sub) populate(sub);
      else it.onClick(() => { const m = new Menu(); populate(m); m.showAtPosition({ x: event?.clientX ?? 120, y: event?.clientY ?? 120 }); });
    });

    menu.addItem((it) => {
      it.setTitle(t("设置预计耗时")).setIcon("clock");
      const curEst = task.estimateMinutes || meta.estimateMinutes || 0;
      const populate = (sub) => {
        for (const [mins, label] of [[15, "15m"], [30, "30m"], [60, "1h"], [120, "2h"]]) {
          sub.addItem((entry) => entry.setTitle(label).setChecked?.(curEst === mins).onClick(() => void board._setCardEstimate(task, mins)));
        }
        sub.addItem((entry) => entry.setTitle(t("自定义耗时…")).onClick(() => {
          new CardTextPromptModal(app, {
            title: t("设置预计耗时"),
            label: t("输入耗时（如 30m / 1.5h / 45）"),
            placeholder: "30m",
            value: curEst ? formatEstimateMinutes(curEst) : "",
            onSubmit: async (raw) => {
              if (!raw) { await board._setCardEstimate(task, 0); return ""; }
              const mins = /^\d+$/.test(raw) ? Number(raw) : parseInlineEstimateMinutes(`~${raw}`);
              if (!(mins > 0)) return t("请输入有效时长，如 30m 或 1.5h");
              await board._setCardEstimate(task, mins);
              return "";
            },
          }).open();
        }));
        if (curEst > 0) sub.addItem((entry) => entry.setTitle(t("清除耗时")).onClick(() => void board._setCardEstimate(task, 0)));
      };
      const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
      if (sub) populate(sub);
      else it.onClick(() => { const m = new Menu(); populate(m); m.showAtPosition({ x: event?.clientX ?? 120, y: event?.clientY ?? 120 }); });
    });

    menu.addItem((it) => it.setTitle(t("编辑任务标题…")).setIcon("pencil").onClick(() => {
      new CardTextPromptModal(app, {
        title: t("编辑任务标题"),
        label: t("任务内容"),
        value: task.titleMarkdown || task.title || "",
        onSubmit: async (val) => {
          if (!val) return t("标题不能为空");
          await board._editCardTitle(task, val);
          return "";
        },
      }).open();
    }));
  }

  menu.addItem((it) => {
    it.setTitle(t("设置重要性")).setIcon("star");
    const curImp = meta.importance || "";
    const populate = (sub) => {
      for (const [val, label] of [["high", t("高重要性")], ["med", t("中重要性")], ["low", t("低重要性")], ["", t("无标记")]]) {
        sub.addItem((entry) => entry.setTitle(label).setChecked?.(curImp === val).onClick(() => board._setCardImportance(task.key, val)));
      }
    };
    const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
    if (sub) populate(sub);
    else it.onClick(() => { const m = new Menu(); populate(m); m.showAtPosition({ x: event?.clientX ?? 120, y: event?.clientY ?? 120 }); });
  });

  menu.addSeparator();
  const isSelected = Boolean(board._selectedKeys?.has?.(task.key));
  const hasMulti = (board._selectedKeys?.size || 0) > 0;
  menu.addItem((it) => it
    .setTitle(isSelected ? t("取消多选此卡") : (hasMulti ? t("加入多选") : t("多选卡片")))
    .setIcon(isSelected ? "square-x" : "list-checks")
    .onClick(() => board._cardHandlers()?.onToggleSelect?.(card)));
  if (hasMulti) {
    menu.addItem((it) => it
      .setTitle(t("清空选择"))
      .setIcon("x")
      .onClick(() => {
        board._selectedKeys?.clear?.();
        board._selectedBarKey = "";
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      }));
  }
  menu.addItem((it) => it.setTitle(isPinned ? t("取消置顶") : t("置顶到快捷槽")).setIcon(isPinned ? "pin-off" : "pin").onClick(() => board._cardHandlers()?.onTogglePin?.(card)));
  menu.addItem((it) => it.setTitle(t("单卡聚焦 / 下钻 (Zoom In)")).setIcon("maximize-2").onClick(() => board._cardHandlers()?.onFocus?.(card)));
  const del = resolveKernelContext(board.plugin).delegation;
  const canContinue = Boolean(
    task.session
    && typeof del?.canContinueSession === "function"
    && del.canContinueSession(task.session)
    && typeof del?.openFollowUp === "function",
  );
  if (task.session) {
    const sid = task.session.sid || task.session.sessionId || "";
    const isBusy = Boolean(
      sid && del?.jobs && Object.values(del.jobs).some((j) =>
        j && j.agent === task.session.agent && j.sessionId === sid
        && ["starting", "running", "needs-approval"].includes(j.state)),
    );
    menu.addItem((it) => it
      .setTitle(t("查看会话记录"))
      .setIcon("messages-square")
      .onClick(() => board._cardHandlers()?.onOpenConv?.(card)));
    if (canContinue) {
      menu.addItem((it) => it
        .setTitle(t("继续对话（追问）"))
        .setIcon("message-square-plus")
        .setDisabled(isBusy)
        .onClick(() => board._cardHandlers()?.onRequestChange?.(card)));
    } else if (canOpenClient(task.session) && typeof del?.openClientSession === "function") {
      menu.addItem((it) => it
        .setTitle(t("在客户端打开"))
        .setIcon("external-link")
        .onClick(() => board._cardHandlers()?.onRequestChange?.(card)));
    }
  }
  const canReassign = Boolean(isNoteTask && (typeof del?.openDelegateModal === "function" || typeof del?.gripSend === "function"));
  if (canReassign && (task.session || task.sid || task.column !== "todo")) {
    menu.addItem((it) => it
      .setTitle(t("重新委派（新会话）"))
      .setIcon("refresh-cw")
      .onClick(() => board._cardHandlers()?.onReassign?.(card)));
  }
  if (isNoteTask || canContinue) {
    menu.addItem((it) => it.setTitle(t("Grill-me · 追问澄清")).setIcon("help-circle").onClick(() => triggerCardAiPrompt(board.plugin, task, "grill-me")));
    menu.addItem((it) => it.setTitle(t("AI 拓展 / Articulate")).setIcon("sparkles").onClick(() => triggerCardAiPrompt(board.plugin, task, "articulate")));
  }
  if (isNoteTask) {
    menu.addItem((it) => it.setTitle(t("打开来源笔记")).setIcon("file-text").onClick(() => board._openSource(card)));
  }

  if (event?.isTrusted && typeof menu.showAtMouseEvent === "function") menu.showAtMouseEvent(event);
  else menu.showAtPosition({ x: event?.clientX ?? 120, y: event?.clientY ?? 120 });
}

export function batchDispatchBoardTasks(plugin, noteTasks = []) {
  const mapped = (noteTasks || [])
    .filter((item) => item && item.kind !== "session" && !item.conflict && item.sourcePath)
    .map((item) => ({
      path: item.sourcePath,
      line: item.line,
      lineText: item.raw,
      title: item.title,
      key: item.key,
      agent: item.agent || "",
      hasExplicitAgent: Boolean(item.agent),
      model: "",
      effort: "",
      childCount: 0,
      draftPath: "",
      sourceLabel: item.projectName || "",
    }));
  if (!mapped.length) return Promise.resolve();
  return resolveKernelContext(plugin).delegation?.openBatchStagedModal?.(mapped);
}

/**
 * Build unified card interaction handlers for the command workbench.
 */
export function buildBoardCardHandlers(board, delCtx) {
  return {
    onOpenSource: (card) => board._openSource(card),
    onSetStatus: (card) => board._commitStatus(card, card._statusEl.value, { undoable: true }),
    onOpenStatusMenu: (card, event) => {
      const task = card?._task;
      if (!task || task.conflict) return;
      openKeywordStatusMenu(board.plugin, {
        currentKeyword: task.kind === "session" ? "" : task.kw,
        includeAutoFollow: false,
        event,
        onChoose: (kw) => { if (kw) void board._commitStatus(card, kw, { undoable: true }); },
      });
    },
    onContextMenu: (card, event) => openBoardCardContextMenu(event, card, board),
    onToggleSelect: (card) => {
      const key = card?._task?.key;
      if (!key) return;
      if (board._selectedKeys.has(key)) board._selectedKeys.delete(key);
      else board._selectedKeys.add(key);
      board._selectedBarKey = board._selectedKeys.size === 1 ? [...board._selectedKeys][0] : "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onCommitStatus: (card, kw) => board._commitStatus(card, kw, { undoable: true }),
    onRequestChange: (card) => {
      const task = card._task;
      if (!task) return;
      const d = delCtx();
      if (task.session && typeof d?.canContinueSession === "function" && d.canContinueSession(task.session) && typeof d?.openFollowUp === "function") {
        d.openFollowUp(task.session, { path: task.sourcePath, line: task.line, blockId: task.blockId, title: task.title });
      } else if (task.session && canOpenClient(task.session) && typeof d?.openClientSession === "function") {
        d.openClientSession(task.session);
      } else if (task.session && typeof d?.openConversation === "function") {
        d.openConversation(task.session);
      } else if (task.kind !== "session" && typeof d?.gripSend === "function") {
        d.gripSend({ path: task.sourcePath, line: task.line, lineText: task.raw });
      }
    },
    onReassign: (card) => {
      const task = card._task;
      if (!task || task.kind === "session") return;
      const d = delCtx();
      if (typeof d?.openDelegateModal === "function") d.openDelegateModal(task.sourcePath, task.line);
      else if (typeof d?.gripSend === "function") d.gripSend({ path: task.sourcePath, line: task.line, lineText: task.raw });
    },
    onToggleDetails: (card) => {
      const key = card._task?.key;
      if (!key) return;
      const currentlyOpen = board._isRecordsExpanded(key);
      if (currentlyOpen) {
        board._expanded.delete(key);
        board._manualCollapsed.add(key);
      } else {
        board._expanded.add(key);
        board._manualCollapsed.delete(key);
      }
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onExpandAllRecords: (card) => {
      const key = card._task?.key;
      if (!key) return;
      board._inPlaceExpanded.add(key);
      board._expanded.add(key);
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onTogglePin: (card) => {
      const key = card._task?.key;
      if (!key) return;
      board._mutateBoardSettings((pb) => {
        const exists = pb.pinnedTasks.includes(key);
        if (exists) pb.pinnedTasks = pb.pinnedTasks.filter((k) => k !== key);
        else pb.pinnedTasks = [key, ...pb.pinnedTasks].slice(0, MAX_PINNED_ITEMS);
      }, { rerender: true });
    },
    onReplyDraft: (key, val) => { board._replyDrafts.set(key, val); },
    onReply: async (card, answer, continueSession) => {
      const task = card._task;
      if (!task || board._replySaving.has(task.key)) return;
      board._replySaving.add(task.key);
      board._taskErrors.delete(task.key);
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      try {
        await board._index.replyToTask(task, answer, { continueSession });
        board._replyDrafts.delete(task.key);
        if (!board._closed) await board.refresh();
      } catch (error) {
        board._taskErrors.set(task.key, error?.message || String(error));
        if (!board._closed && board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      } finally {
        board._replySaving.delete(task.key);
      }
    },
    onDispatch: (card) => {
      const item = card._task;
      if (item?.kind !== "session") delCtx()?.gripSend?.({ path: item.sourcePath, line: item.line, lineText: item.raw });
    },
    onOpenConv: (card) => {
      const item = card._task;
      if (item?.session) delCtx()?.openConversation?.(item.session);
    },
    onJumpProject: (task) => {
      if (!task?.projectId) return;
      board._selection = { project: task.projectId, cwd: task.projectCwd || "", notePath: task.projectNotePath || "" };
      board._focusKey = "";
      board._frozenOrder = null;
      board._pushNavSnapshot();
      void board.refresh();
    },
    onCardClick: (card, event) => {
      const selText = card.ownerDocument?.defaultView?.getSelection?.()?.toString?.() || "";
      if (selText.trim()) return;
      const key = card._task?.key;
      if (!key) return;
      if (event?.metaKey || event?.ctrlKey) {
        board._cardHandlers()?.onToggleSelect?.(card, event);
        return;
      }
      board._focusedCardKey = key;
      board._cardHandlers()?.onToggleDetails?.(card);
    },
    onSelectCard: (card, event) => {
      const selText = card.ownerDocument?.defaultView?.getSelection?.()?.toString?.() || "";
      if (selText.trim()) return;
      const key = card._task?.key;
      if (!key) return;
      const multi = Boolean(event?.metaKey || event?.ctrlKey);
      if (!multi) {
        const hadOnly = board._selectedKeys.size === 1 && board._selectedKeys.has(key);
        board._selectedKeys.clear();
        if (!hadOnly) board._selectedKeys.add(key);
      } else if (board._selectedKeys.has(key)) {
        board._selectedKeys.delete(key);
      } else {
        board._selectedKeys.add(key);
      }
      board._selectedBarKey = board._selectedKeys.size === 1 ? key : "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onFocus: (card) => {
      const key = card._task?.key;
      if (!key) return;
      if (typeof board._zoomIntoCard === "function") board._zoomIntoCard(key);
      else {
        board._focusKey = key;
        board._pushNavSnapshot();
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      }
    },
    onDragStart: (card, e) => {
      const item = card._task;
      if (!item || item.kind === "session" || item.conflict) return;
      board._draggingCard = card;
      e.dataTransfer?.setData?.(BOARD_CARD_MIME, item.key);
      e.dataTransfer?.setData?.("text/plain", item.title || "");
    },
    onDragEnd: () => { board._draggingCard = null; },
  };
}
