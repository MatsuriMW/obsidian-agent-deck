// Card and collapsible group renderers/patchers for AgentDeckView.

import { Menu } from "obsidian";
import { AGENTS, AGENT_ORDER, SESSION_MIME, fmtMin, fmtTok, timeAgo, truncate } from "./constants.js";
import { isPrimaryMod } from "./host-bridge.js";
import { agentIcon, setLucide, stateIcon } from "./icons.js";
import { lattice } from "./lattice.js";
import { t } from "./i18n.js";
import { agentDropMeta, workspaceLabel } from "./workflow.js";
import { formatHostProjectLabel, matchesHostFilter, remoteHostLabel } from "./remote-ssh-config.js";
import { isAmbientSession } from "./staged-queue.js";
import { patchAttr, patchClass, patchStyleVar, reconcileKeyed } from "./ui-reactive.js";
import { isActiveNowSession } from "./session-groups.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

function stateChip(s) {
  const st = s.state || "idle";
  if (st === "run") return { cls: "is-live", label: t("在跑") };
  if (st === "wait") return { cls: "is-wait", label: t("等你") };
  if (st === "quiet") return { cls: "is-quiet", label: t("安静") };
  if (st === "error") return { cls: "is-error", label: t("出错") };
  if (st === "limit") return { cls: "is-error", label: t("限额") };
  if (st === "queued") return { cls: "is-quiet", label: t("排队续跑") };
  if (st === "needs-approval") return { cls: "is-wait", label: t("等你允许") };
  if (st === "done") return { cls: "is-done", label: t("完成") };
  if (st === "cancelled") return { cls: "is-quiet", label: t("已取消") };
  return null;
}

export function createAgentCard(view, parent, id, today, mode = "grid", ctx = null) {
  const card = parent.createDiv({ cls: `ad-agentcard ad-agentcard--${mode}` });
  card.dataset.agent = id;
  const p = view.plugin;
  const initDrop = agentDropMeta(p, id, false);
  if (!initDrop.delegable) {
    card.addEventListener("dragover", (e) => {
      if (view._dragAgent || !p.acceptsItemDrag(e)) return;
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      card.addClass("is-drop-blocked");
    });
    card.addEventListener("dragleave", (e) => {
      if (!card.contains(e.relatedTarget)) card.removeClass("is-drop-blocked");
    });
    card.addEventListener("drop", () => {
      card.removeClass("is-drop-blocked");
    });
  } else {
    card.addEventListener("dragover", (e) => {
      if (view._dragAgent || !p.acceptsItemDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      const mod = isPrimaryMod(e);
      const nextMeta = mod ? "1" : "0";
      if (card.dataset.adHoverMeta !== nextMeta) {
        card.dataset.adHoverMeta = nextMeta;
        const m = agentDropMeta(p, id, mod);
        card.addClass("is-drop");
        card.toggleClass("is-cli", m.cli);
        patchAttr(card, "data-drop-hint", m.hint);
      }
    });
    card.addEventListener("dragleave", (e) => {
      if (!card.contains(e.relatedTarget)) {
        delete card.dataset.adHoverMeta;
        card.removeClass("is-drop");
        card.removeClass("is-cli");
        patchAttr(card, "data-drop-hint", card.dataset.dropHintDefault || "");
      }
    });
    card.addEventListener("drop", (e) => {
      if (view._dragAgent || !p.acceptsItemDrag(e)) return;
      e.preventDefault();
      delete card.dataset.adHoverMeta;
      card.removeClass("is-drop");
      card.removeClass("is-cli");
      patchAttr(card, "data-drop-hint", card.dataset.dropHintDefault || "");
      const m = agentDropMeta(p, id, isPrimaryMod(e));
      p.delegateDrop(id, p.readItemDrag(e), card, { cli: m.cli, explicitAgent: true });
    });
  }
  updateAgentCard(view, card, id, today, mode, ctx);
  return card;
}

export function updateAgentCard(view, card, id, today, mode = "grid", ctx = null) {
  const p = view.plugin;
  const a = AGENTS[id];
  const enabled = p.agentEnabled(id);
  const primary = p.isPrimary(id);
  const pinned = ctx?.pinnedSet ? ctx.pinnedSet.has(id) : view.agentLayout().pinned.includes(id);
  const by = (today && today.by && today.by[id]) || null;
  const hostFilter = view.hostFilter || "all";
  const agentLive = ctx?.liveByAgent
    ? (ctx.liveByAgent.get(id) || [])
    : p.liveSessions({ hours: 24 }).filter((x) => x.agent === id);
  const live = agentLive.filter((x) => matchesHostFilter(x, hostFilter));
  const running = live.filter((x) => ["run", "starting", "running", "busy"].includes(x.state)).length;
  const current = mode === "list"
    ? live.find((session) => ["run", "starting", "running", "busy", "wait", "needs-approval"].includes(session.state))
    : null;
  const handoffJobs = Object.values(p.jobs || {}).filter((j) => j.agent === id && j.handoff && j.state === "starting" && !j.sessionId);
  const showSpark = mode === "list" && p.settings.ui.showSparkline !== false;

  const initDrop = agentDropMeta(p, id, false);
  patchClass(card, "ad-agentcard--list", mode === "list");
  patchClass(card, "ad-agentcard--grid", mode !== "list");
  patchClass(card, "is-off", !enabled);
  patchClass(card, "is-primary", primary);
  patchClass(card, "is-no-drop", !initDrop.delegable);
  patchClass(card, "is-running", running > 0);
  patchStyleVar(card, "--ad-agent", a.color);
  patchStyleVar(card, "--ad-agent-soft", a.soft);
  card.dataset.dropHintDefault = initDrop.hint;
  if (!card.dataset.adHoverMeta) patchAttr(card, "data-drop-hint", initDrop.hint);

  const sig = `${mode}|${hostFilter}|${enabled ? 1 : 0}|${primary ? 1 : 0}|${pinned ? 1 : 0}|${running}|${by?.wall || 0}|${by?.out || 0}|${by?.sessions || 0}|${current?.title || ""}|${current?.step || ""}|${current?.cwd || ""}|${showSpark ? 1 : 0}|${handoffJobs.map((j) => `${j.id}:${j.name}:${j.cli ? 1 : 0}`).join(",")}`;
  if (card._adSig === sig && card.children?.length) return;
  card._adSig = sig;
  card.empty();

  const isMobile = resolveKernelContext(p).host.isMobile;
  const top = card.createDiv({ cls: "ad-agentcard__top" });
  const grip = top.createEl("button", { cls: "ad-agentcard__grip ad-linkbtn", attr: { ...(isMobile ? {} : { draggable: "true" }), "aria-label": t("拖动排序；方向键调整位置"), title: t("拖动排序；方向键调整位置") } });
  setLucide(grip, "grip-vertical");
  const mark = top.createEl("button", { cls: "ad-agentcard__mark", attr: { "aria-label": t("打开 {name}", { name: a.name }) } });
  agentIcon(mark.createSpan({ cls: "ad-glyph" }), id);
  mark.onclick = (e) => { e.stopPropagation(); p.openAgentApp(id); };
  const name = top.createDiv({ cls: "ad-agentcard__name" });
  name.createDiv({ cls: "ad-agentcard__title", text: mode === "list" ? a.name : a.short, attr: { title: a.name } });
  const where = name.createDiv({ cls: "ad-agentcard__where", text: running ? t("{n} 个在跑", { n: running }) : (by ? t("{n} 个会话", { n: by.sessions || 0 }) : t("今天还没动")) });
  if (pinned) {
    const pin = where.createSpan({ cls: "ad-agentcard__pin", attr: { "aria-label": t("已置顶"), title: t("已置顶") } });
    setLucide(pin, "pin");
  }
  const star = top.createEl("button", { cls: "ad-star" + (primary ? " is-on" : ""), attr: { "aria-label": primary ? t("取消主力") : t("设为主力（最多三个）") } });
  setLucide(star, primary ? "star" : "star-off");
  star.onclick = (e) => { e.stopPropagation(); p.togglePrimary(id); };
  const stats = card.createDiv({ cls: "ad-agentcard__stats" });
  stats.createSpan({ text: fmtMin(by ? by.wall : 0) });
  stats.createSpan({ cls: "ad-dot", text: "·" });
  stats.createSpan({ text: fmtTok(by ? by.out : 0) + " tok" });
  if (mode === "list") {
    card.createDiv({ cls: "ad-agentcard__detail", text: t("今天 {n} 个会话 · 追踪中", { n: by?.sessions || 0 }) });
    if (current) {
      const context = card.createDiv({ cls: "ad-agentcard__context", text: current.title || current.step || workspaceLabel(current.cwd) });
      context.title = [current.title, current.cwd, current.step].filter(Boolean).join(" · ");
    }
    if (showSpark) {
      const trend = card.createDiv({ cls: "ad-agentcard__trend" });
      trend.createSpan({ text: t("近 14 天") });
      view.sparkline(trend.createDiv({ cls: "ad-spark" }), id);
    }
  }
  for (const job of handoffJobs) {
    const row = card.createDiv({ cls: "ad-handoff" });
    lattice(row.createSpan({ cls: "ad-handoff__icon" }), "ripple");
    row.createSpan({ cls: "ad-handoff__text", text: job.cli ? t("等终端里的会话：{name}", { name: truncate(job.name, 16) }) : t("等你在 {agent} 里发出：{name}", { agent: a.short, name: truncate(job.name, 18) }) });
    const x = row.createEl("button", { cls: "ad-handoff__x", attr: { "aria-label": t("不等了") } });
    setLucide(x, "x");
    x.onclick = (e) => { e.stopPropagation(); p.cancelJob(job.id); };
  }
  grip.ondragstart = (e) => {
    e.stopPropagation();
    view._dragAgent = id;
    e.dataTransfer.setData("application/x-agent-deck-card", id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setDragImage(card, 12, 12);
    card.addClass("is-dragging");
  };
  grip.ondragend = () => { view._dragAgent = null; view.render(); };
  grip.onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === "ArrowDown" || e.key === "ArrowRight";
    const ids = view.visibleAgentIds().filter((x) => view.agentPriority(x) === view.agentPriority(id));
    const target = ids[ids.indexOf(id) + (next ? 1 : -1)];
    if (target) Promise.resolve(view.moveAgentCard(id, target, next)).then(() => view.contentEl.querySelector(`[data-agent="${id}"] .ad-agentcard__grip`)?.focus());
  };
  const more = top.createEl("button", { cls: "ad-linkbtn ad-agentcard__more", attr: { "aria-label": t("管理 {name} 卡片", { name: a.name }) } });
  setLucide(more, "ellipsis");
  more.onclick = (e) => {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle(t("扫描最近 7 天的会话")).setIcon("refresh-cw").onClick(() => p.scanNow(false, { agent: id, days: 7 })));
    menu.addItem((item) => item.setTitle(pinned ? t("取消置顶") : t("置顶卡片")).setIcon(pinned ? "pin-off" : "pin").onClick(() => view.updateAgentCards((layout) => { layout.pinned = pinned ? layout.pinned.filter((x) => x !== id) : [...layout.pinned, id]; })));
    menu.addItem((item) => item.setTitle(t("关闭追踪并隐藏")).setIcon("eye-off").setDisabled(primary).onClick(() => p.setAgentEnabled(id, false)));
    menu.addItem((item) => item.setTitle(t("从侧边栏移除")).setIcon("minus").onClick(() => view.updateAgentCards((layout) => { layout.hidden.push(id); })));
    menu.showAtMouseEvent(e);
  };
}

export function createSessionCard(view, parent, s, compact, depth = 0, { inProjects = false } = {}) {
  const p = view.plugin;
  const card = parent.createDiv({ cls: `ad-sess ${compact ? "is-now" : ""}` });
  card.draggable = !resolveKernelContext(p).host.isMobile;
  card._adSession = s;
  card._adCompact = Boolean(compact);
  card._adInProjects = Boolean(inProjects);
  const open = () => {
    const cur = card._adSession;
    const pend = Boolean(cur.isPendingJob && cur.job && !cur.job.sessionId);
    if (pend && cur.job?.path && p.openMirrorSource) return p.openMirrorSource(cur.job.path, cur.job.line || 0);
    if (pend && cur.job?.id && p.openJob) return p.openJob(cur.job.id);
    return p.openSession(cur.agent, cur.sid, cur.app, cur);
  };
  card._adOpen = open;
  card.addEventListener("dragstart", (e) => {
    const cur = card._adSession;
    const curTitle = cur.title || truncate(cur.text || cur.step || "未命名会话", 60);
    e.dataTransfer.setData(SESSION_MIME, JSON.stringify({ agent: cur.agent, sid: cur.sid, title: curTitle, app: cur.app || "", state: cur.state || "" }));
    e.dataTransfer.setData("text/plain", curTitle);
    e.dataTransfer.effectAllowed = "all";
    card.addClass("is-dragging");
    document.body.classList.add("ad-dragging-session");
    if (card._adCompact) { view._dragSid = cur.sid; view._nowDropped = false; }
  });
  card.addEventListener("dragend", () => {
    card.removeClass("is-dragging");
    document.body.classList.remove("ad-dragging-session");
    if (!card._adCompact) return;
    view._dragSid = null;
    if (view._pendingRender || !view._nowDropped) { view._pendingRender = false; view.render(); }
  });
  card.addEventListener("dragover", (e) => {
    if (!p.acceptsItemDrag(e)) return;
    if (card._adPending) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "link";
    card.addClass("is-drop");
  });
  card.addEventListener("dragleave", (e) => { if (!card.contains(e.relatedTarget)) card.removeClass("is-drop"); });
  card.addEventListener("drop", (e) => {
    if (card._adPending || !p.acceptsItemDrag(e)) return;
    e.preventDefault();
    card.removeClass("is-drop");
    const cur = card._adSession;
    const curTitle = sessionDisplayTitle(p, cur);
    p.bindItemToSession(p.readItemDrag(e), { agent: cur.agent, sid: cur.sid, title: curTitle, app: cur.app || "", state: cur.state || "" }, { direct: Boolean(e.altKey) });
  });
  card.addEventListener("contextmenu", (e) => {
    if (!card._adCompact && !card._adInProjects) return;
    e.preventDefault();
    const cur = card._adSession;
    const m = new Menu();
    m.addItem((i) => i.setTitle(t("打开会话")).setIcon("arrow-up-right").onClick(open));
    if (card._adCompact) {
      const ambient = isAmbientSession(p.settings, cur, p.jobs);
      m.addItem((i) => i.setTitle(ambient ? t("升为主线") : t("降为辅助并发")).setIcon(ambient ? "arrow-up" : "bell-off").onClick(() => p.setSessionAmbient?.(cur, !ambient)));
    }
    const removeTitle = card._adInProjects ? t("从侧边栏移除") : t("从「现在」移除");
    m.addItem((i) => i.setTitle(removeTitle).setIcon("x").onClick(() => view.removeFromNow(cur.sid)));
    m.showAtMouseEvent(e);
  });
  card.onclick = open;
  updateSessionCard(view, card, s, compact, depth, { inProjects });
  return card;
}

const SESSION_PATH_TOKEN_RE = /@?(?:\/Users\/|~\/|[A-Za-z]:[\\/])(?:[^\s，,。；;）)]|\\ )+/g;

export function fallbackSessionPromptTitle(text = "") {
  const segments = String(text || "").split(" / ").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!segments.length) return "";
  for (const seg of segments) {
    const cleaned = seg.replace(SESSION_PATH_TOKEN_RE, " ").replace(/\s+/g, " ").trim();
    if (cleaned && !/^[0-9a-f]{24,}$/i.test(cleaned)) return truncate(cleaned, 60);
  }
  for (const seg of segments) {
    const hit = seg.match(SESSION_PATH_TOKEN_RE)?.[0] || "";
    const base = hit.replace(/^@/, "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";
    if (base) return truncate(base, 60);
  }
  return truncate(segments[0], 60);
}

function sessionDisplayTitle(p, s) {
  const cached = !s?.title ? (p?.sessionTitles?.cachedTitle?.(s?.sid) || p?.settings?.menuBarAutoTitles?.[s?.sid]?.title || "") : "";
  return s?.title || cached || fallbackSessionPromptTitle(s?.text) || truncate(s?.step || "未命名会话", 60);
}

export function updateSessionCard(view, card, s, compact, depth = 0, { inProjects = false } = {}) {
  const p = view.plugin;
  const a = AGENTS[s.agent] || AGENTS.claude;
  const title = sessionDisplayTitle(p, s);
  const isPending = Boolean(s.isPendingJob && s.job && !s.job.sessionId);
  const hasConversation = !isPending && AGENT_ORDER.includes(s.agent);
  const live = ["run", "starting", "running"].includes(s.state);
  const wait = ["wait", "quiet", "needs-approval"].includes(s.state);
  const settled = !live && !wait && !["error", "limit", "queued"].includes(s.state);
  const prog = p.sessionProgressText ? p.sessionProgressText(s, s.job) : "";
  const subs = p.usage?.subsOf ? p.usage.subsOf(s.sid).filter((r) => r.state !== "done" && r.state !== "fail" && r.state !== "error" && Date.now() - (r.at || r.start || 0) < 5 * 60e3) : [];
  const ago = timeAgo(s.lastAt);

  card._adSession = s;
  card._adCompact = Boolean(compact);
  card._adInProjects = Boolean(inProjects);
  card._adPending = isPending;

  card.dataset.sid = s.sid;
  card.dataset.agent = s.agent || "";
  card.dataset.title = title;
  card.dataset.app = s.app || "";
  card.dataset.state = s.state || "";
  if (isPending) card.dataset.pending = "1";
  else delete card.dataset.pending;

  patchClass(card, "is-now", compact);
  patchClass(card, "is-no-drop", isPending);
  patchClass(card, "is-child", depth > 0);
  patchClass(card, "is-live", live);
  patchClass(card, "is-wait", wait);
  patchClass(card, "is-settled", settled);
  patchClass(card, "has-conversation", hasConversation);
  patchClass(card, "has-x", compact);
  patchStyleVar(card, "--ad-agent", a.color);
  patchStyleVar(card, "--ad-agent-soft", a.soft);
  if (depth > 0) patchStyleVar(card, "--ad-tree-depth", String(depth));

  const sig = `${compact ? 1 : 0}|${inProjects ? 1 : 0}|${depth}|${isPending ? 1 : 0}|${s.agent}|${s.remoteHost || ""}|${s.state || ""}|${title}|${s.cwd || ""}|${prog}|${s.step || ""}|${ago}|${s.tokens || 0}|${s.parentSid || ""}|${s.parentTitle || ""}|${s.deskTitle || ""}|${subs.length}:${subs.map((r) => r.desc || r.type).join(",")}|${s.sideChats || 0}:${s.sideSince || 0}`;
  if (card._adSig === sig && card.children?.length) return;
  card._adSig = sig;
  card.empty();

  const icon = card.createDiv({ cls: "ad-sess__mark" });
  agentIcon(icon.createSpan({ cls: "ad-glyph" }), s.agent);
  const body = card.createDiv({ cls: "ad-sess__body" });
  const titleRow = body.createDiv({ cls: "ad-sess__title" });
  titleRow.createSpan({ cls: "ad-sess__name", text: title });
  if (s.remoteHost) {
    const hb = titleRow.createSpan({ cls: "ad-side" });
    setLucide(hb.createSpan({ cls: "ad-side__icon" }), "server");
    hb.createSpan({ text: remoteHostLabel(s.remoteHost, p.settings) });
  }
  const st = stateChip(s);
  if (st) {
    const chip = titleRow.createSpan({ cls: `ad-state ${st.cls}` });
    const sic = chip.createSpan({ cls: "ad-state__icon" });
    if (st.cls === "is-live") lattice(sic, "orbit");
    else stateIcon(sic, s.state);
    chip.createSpan({ text: st.label });
  }
  if (subs.length) {
    const sb = titleRow.createSpan({ cls: "ad-side" });
    setLucide(sb.createSpan({ cls: "ad-side__icon" }), "bot");
    sb.createSpan({ text: subs.length > 1 ? t("子代理 ×{n}", { n: subs.length }) : t("子代理") });
    sb.title = subs.map((r) => r.desc || r.type || "subagent").join("\n");
  }
  if (s.sideChats) {
    const sc = titleRow.createSpan({ cls: "ad-side" });
    setLucide(sc.createSpan({ cls: "ad-side__icon" }), "message-square");
    sc.createSpan({ text: s.sideChats > 1 ? `side chat ×${s.sideChats}` : "side chat" });
    if (s.sideSince) sc.title = t("{ago}开的", { ago: timeAgo(s.sideSince) });
  }
  const sub = body.createDiv({ cls: "ad-sess__sub" });
  sub.createSpan({ text: a.short });
  if (s.cwd) sub.createSpan({ text: "·" });
  if (s.cwd) sub.createSpan({ cls: "ad-sess__cwd", text: truncate(workspaceLabel(s.cwd), 34), attr: { title: s.cwd } });
  if (prog) { sub.createSpan({ text: "·" }); sub.createSpan({ cls: "ad-sess__prog", text: prog }); }
  if (s.step) { sub.createSpan({ text: "·" }); sub.createSpan({ cls: "ad-sess__step", text: truncate(s.step, 34) }); }
  sub.createSpan({ text: "·" });
  sub.createSpan({ text: ago });
  if (s.tokens) { sub.createSpan({ text: "·" }); sub.createSpan({ cls: "ad-sess__tok", text: fmtTok(s.tokens) + " tok" }); }
  if (s.parentSid) {
    const kin = body.createDiv({ cls: "ad-sess__kin" });
    kin.createSpan({ cls: "ad-sess__kinmark", text: "↳" });
    kin.createSpan({ cls: "ad-sess__kintitle", text: t("从「{title}」开出", { title: truncate(s.parentTitle || t("母会话"), 24) }) });
    if (s.deskTitle && s.deskTitle !== s.title) kin.title = t("桌面版里的标题：{title}", { title: s.deskTitle });
  }
  if (hasConversation) {
    const conversation = card.createEl("button", { cls: "ad-arrow", attr: { "aria-label": t("查看对话、续聊与归档") } });
    setLucide(conversation.createSpan({ cls: "ad-arrow__icon" }), "messages-square");
    conversation.onclick = (e) => { e.stopPropagation(); p.openConversation(card._adSession); };
  }
  if (compact) {
    const xLabel = inProjects ? t("从侧边栏移除") : t("从「现在」移除");
    const x = card.createEl("button", { cls: "ad-arrow ad-sess__x", attr: { "aria-label": xLabel } });
    setLucide(x.createSpan({ cls: "ad-arrow__icon" }), "x");
    x.onclick = (e) => { e.stopPropagation(); view.removeFromNow(card._adSession.sid); };
  }
  const go = card.createEl("button", { cls: "ad-arrow", attr: { "aria-label": t("打开会话") } });
  setLucide(go.createSpan({ cls: "ad-arrow__icon" }), "arrow-up-right");
  go.onclick = (e) => { e.stopPropagation(); card._adOpen(); };
}

function projectGroupDisplayName(g, settings) {
  return g?.remoteHost && g?.rawBaseName
    ? formatHostProjectLabel(g.remoteHost, g.rawBaseName, settings)
    : g?.name || "";
}

export function fillNowProjectGroup(view, card, g, collapsed) {
  const p = view.plugin;
  patchClass(card, "is-collapsed", collapsed);
  patchClass(card, "is-open", !collapsed);
  patchClass(card, "has-attention", Boolean(g.counts.attention));
  card.dataset.project = g.id;
  const head = card._head || (card._head = card.createDiv({ cls: "ad-projgroup__head" }));
  head.empty();
  const displayName = projectGroupDisplayName(g, p.settings);
  const toggle = head.createEl("button", { cls: "ad-projgroup__toggle", attr: { type: "button", title: g.cwds[0] || displayName } });
  toggle.createSpan({ cls: "ad-projgroup__chev", text: collapsed ? "▸" : "▾" });
  toggle.createSpan({ cls: "ad-projgroup__name", text: displayName });
  const glyphs = toggle.createSpan({ cls: "ad-projgroup__agents" });
  for (const id of g.agents.slice(0, 4)) agentIcon(glyphs.createSpan({ cls: "ad-glyph" }), id);
  const badges = toggle.createSpan({ cls: "ad-projgroup__badges" });
  if (g.counts.running) badges.createSpan({ cls: "ad-projbadge is-live", text: t("{n} 在跑", { n: g.counts.running }) });
  if (g.counts.waiting) badges.createSpan({ cls: "ad-projbadge is-wait", text: t("{n} 等你", { n: g.counts.waiting }) });
  if (g.counts.error || g.counts.limit) badges.createSpan({ cls: "ad-projbadge is-error", text: t("{n} 异常", { n: g.counts.error + g.counts.limit }) });
  const toggleHandler = () => {
    if (view.collapsedNowProjects.has(g.id)) view.collapsedNowProjects.delete(g.id);
    else view.collapsedNowProjects.add(g.id);
    view.render();
  };
  toggle.onclick = toggleHandler;
  head.onclick = (e) => {
    if (e?.target?.closest?.("button, a, input, select")) return;
    toggleHandler();
  };
  const actions = head.createDiv({ cls: "ad-projgroup__actions" });
  if (!g.isStandalone && !g.remoteHost && g.cwds[0] && p.openProjectFolder) {
    const dirBtn = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", "aria-label": t("打开项目目录：{cwd}", { cwd: g.cwds[0] }), title: t("打开项目目录：{cwd}", { cwd: g.cwds[0] }) } });
    setLucide(dirBtn.createSpan({ cls: "ad-iconbtn__icon" }), "folder-open");
    dirBtn.onclick = (e) => { e.stopPropagation(); p.openProjectFolder(g.cwds[0]); };
  }
  if (!g.remoteHost && p.openProjectWorkbench) {
    const wb = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", "aria-label": t("在项目工作台编排小队"), title: t("在项目工作台编排小队") } });
    setLucide(wb.createSpan({ cls: "ad-iconbtn__icon" }), "folder-kanban");
    wb.onclick = (e) => { e.stopPropagation(); p.openProjectWorkbench({ projectName: g.isStandalone ? "" : g.name, cwd: g.cwds[0] || p.vaultPath }); };
  }
  if (g.activeJobIds.length && p.cancelProjectJobs) {
    const stop = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--xs is-danger", attr: { type: "button", "aria-label": t("停止本项目的活跃任务"), title: t("停止本项目的活跃任务") } });
    setLucide(stop.createSpan({ cls: "ad-iconbtn__icon" }), "square");
    stop.onclick = (e) => { e.stopPropagation(); p.cancelProjectJobs(g.id, g.activeJobIds); };
  }
  if (!collapsed) {
    if (!card._body) card._body = card.createDiv({ cls: "ad-projgroup__list" });
    reconcileKeyed(card._body, g.sessions, {
      keyOf: (s) => s.sid,
      create: (s) => createSessionCard(view, card._body, s, true),
      update: (el, s) => updateSessionCard(view, el, s, true, 0),
    });
  } else if (card._body) {
    card._body.remove?.();
    card._body = null;
  }
}

export function fillNowStatusGroup(view, card, g, collapsed) {
  patchClass(card, "is-collapsed", collapsed);
  patchClass(card, "is-open", !collapsed);
  patchClass(card, "has-attention", Boolean(g.attention));
  card.dataset.status = g.id;
  const head = card._head || (card._head = card.createDiv({ cls: "ad-projgroup__head" }));
  head.empty();
  const toggle = head.createEl("button", { cls: "ad-projgroup__toggle", attr: { type: "button" } });
  toggle.createSpan({ cls: "ad-projgroup__chev", text: collapsed ? "▸" : "▾" });
  toggle.createSpan({ cls: "ad-projgroup__name", text: t(g.label) });
  const badges = toggle.createSpan({ cls: "ad-projgroup__badges" });
  badges.createSpan({ cls: `ad-projbadge is-${g.tone}`, text: String(g.sessions.length) });
  toggle.onclick = () => {
    if (view.collapsedNowStatus.has(g.id)) view.collapsedNowStatus.delete(g.id);
    else view.collapsedNowStatus.add(g.id);
    view.render();
  };
  if (!collapsed) {
    if (!card._body) card._body = card.createDiv({ cls: "ad-projgroup__list" });
    reconcileKeyed(card._body, g.sessions, {
      keyOf: (s) => s.sid,
      create: (s) => createSessionCard(view, card._body, s, true),
      update: (el, s) => updateSessionCard(view, el, s, true, 0),
    });
  } else if (card._body) {
    card._body.remove?.();
    card._body = null;
  }
}

export function fillStackGroup(view, stack, sec, g, kind, ordered, depthOf, maxCards) {
  const isProj = kind === "project";
  const id = isProj ? g.id : g.agent;
  const lead = AGENTS[isProj ? g.agents[0] : g.agent] || AGENTS.claude;
  patchClass(stack, "is-collapsed", g.stacked);
  patchClass(stack, "is-expanded", !g.stacked);
  patchClass(stack, "ad-stack--project", isProj);
  if (isProj) stack.dataset.project = id;
  else stack.dataset.agent = id;
  patchStyleVar(stack, "--ad-agent", lead.color);
  patchStyleVar(stack, "--ad-agent-soft", lead.soft);

  const projLabel = isProj ? projectGroupDisplayName(g, view.plugin.settings) : "";
  const items = ordered(g.visibleItems);
  const sig = `${kind}|${projLabel}|${g.stacked ? 1 : 0}|${g.items.length}|${g.unshownCount}|${items.map((s) => `${s.sid}:${s.state}:${s.lastAt}:${s.step || ""}:${sessionDisplayTitle(view.plugin, s)}:${depthOf(s)}`).join("|")}`;
  if (stack._adSig === sig && stack.children?.length) return;
  stack._adSig = sig;
  stack.empty();
  if (g.stacked) {
    const expand = () => view.toggleStackGroup(sec, stack, id, true, kind);
    const topWrap = stack.createDiv({ cls: "ad-stack__top" });
    createSessionCard(view, topWrap, g.visibleItems[0], false, depthOf(g.visibleItems[0]));
    const topCard = topWrap.firstElementChild;
    if (topCard) topCard.onclick = expand;
    const bar = stack.createEl("button", { cls: "ad-stack__bar", attr: { type: "button" } });
    const labelText = isProj
      ? t("{project} · 共 {total} 条对话 · 点击展开 +{more}", { project: projLabel, total: g.items.length, more: g.items.length - 1 })
      : t("共 {total} 条 {agent} 对话 · 点击展开 +{more}", { total: g.items.length, agent: lead.short, more: g.items.length - 1 });
    bar.createSpan({ cls: "ad-stack__label", text: labelText });
    bar.createSpan({ cls: "ad-stack__chev", text: "▾" });
    bar.onclick = expand;
    return;
  }
  const head = stack.createEl("button", { cls: "ad-stack__head", attr: { type: "button" } });
  const headLeft = head.createSpan({ cls: "ad-stack__title" });
  if (isProj) {
    for (const aid of g.agents.slice(0, 3)) agentIcon(headLeft.createSpan({ cls: "ad-glyph" }), aid);
    headLeft.createSpan({ text: t("{project} · 共 {total} 条对话", { project: projLabel, total: g.items.length }) });
  } else {
    agentIcon(headLeft.createSpan({ cls: "ad-glyph" }), g.agent);
    headLeft.createSpan({ text: t("{agent} · 共 {total} 条对话", { agent: lead.short, total: g.items.length }) });
  }
  head.createSpan({ cls: "ad-stack__toggle", text: `${t("收起")} ▴` });
  head.onclick = () => view.toggleStackGroup(sec, stack, id, false, kind);
  const body = stack.createDiv({ cls: "ad-stack__list" });
  for (const s of items) createSessionCard(view, body, s, false, depthOf(s));
  if (g.unshownCount > 0) {
    stack.createDiv({ cls: "ad-stack__foot", text: t("已达单页 {max} 张卡片上限，另有 {n} 条较早会话未显示", { max: maxCards, n: g.unshownCount }) });
  }
}

export function fillProjectFolderCard(view, card, folder, {
  collapsed = false,
  limit = 8,
  days = 7,
  notePath = "",
  priority = "",
  pinned = false,
  remark = "",
  goals = "",
  nonGoals = "",
  ruleFile = "",
  ruleSummary = "",
  refCount = 0,
  boardLinked = false,
  boardLocked = false,
  activityClass = "",
  selected = false,
  onToggle = null,
  onShowMore = null,
  onSyncMirrors = null,
  onOpenTasks = null,
  onOpenAttention = null,
  onOpenNote = null,
  onBindNote = null,
  onEditRemark = null,
  onPin = null,
  priorities = [],
  onPriority = null,
  onDragStart = null,
  onDragEnd = null,
  onResetOrder = null,
  onRemoveFolder = null,
} = {}) {
  const p = view.plugin;
  const delegation = resolveKernelContext(p).delegation;
  patchClass(card, "is-collapsed", collapsed);
  patchClass(card, "is-open", !collapsed);
  patchClass(card, "has-attention", Boolean(folder.counts.attention));
  patchClass(card, "is-attention", activityClass === "is-attention");
  patchClass(card, "is-active", activityClass === "is-active");
  patchClass(card, "is-quiet", activityClass === "is-quiet");
  patchClass(card, "is-selected-bar", Boolean(selected));
  patchClass(card, "is-board-linked", Boolean(boardLinked));
  patchClass(card, "is-board-locked", Boolean(boardLocked));
  card.dataset.project = folder.id;

  const head = card._head || (card._head = card.createDiv({ cls: "ad-projgroup__head" }));
  head.empty();
  head.onclick = onToggle
    ? (e) => {
      if (e?.target?.closest?.("button, a, input, select, .ad-projfolder__grip")) return;
      onToggle();
    }
    : null;
  const displayName = projectGroupDisplayName(folder, p.settings);
  if (onDragStart) {
    const grip = head.createSpan({
      cls: "ad-projfolder__grip",
      attr: { ...(resolveKernelContext(p).host.isMobile ? {} : { draggable: "true" }), title: t("拖动项目排序"), "aria-hidden": "true" },
    });
    setLucide(grip, "grip-vertical");
    grip.ondragstart = onDragStart;
    grip.ondragend = onDragEnd;
  }
  const toggle = head.createEl("button", {
    cls: "ad-projgroup__toggle", attr: { type: "button", title: folder.cwd || displayName, "aria-expanded": String(!collapsed) },
  });
  if (!boardLocked) toggle.createSpan({ cls: "ad-projgroup__chev", text: collapsed ? "▸" : "▾" });
  const ico = toggle.createSpan({ cls: "ad-projfolder__ico" });
  setLucide(ico, collapsed ? "folder" : "folder-open");
  toggle.createSpan({ cls: "ad-projgroup__name", text: displayName });
  if (pinned) setLucide(toggle.createSpan({ cls: "ad-projfolder__ico is-pinned", attr: { title: t("已置顶") } }), "pin");
  toggle.onclick = onToggle ? () => onToggle() : null;

  if (priority) {
    const prioEl = head.createSpan({ cls: "ad-projfolder__priority", text: priority, attr: { title: t("优先级 {level}", { level: priority }) } });
    prioEl.dataset.prio = priority.toLowerCase();
  }

  const badges = head.createSpan({ cls: "ad-projgroup__badges" });
  if (folder.counts.running) badges.createSpan({ cls: "ad-projbadge is-live", text: t("{n} 在跑", { n: folder.counts.running }) });
  if (folder.counts.waiting) {
    const waitEl = onOpenAttention
      ? badges.createEl("button", { cls: "ad-projbadge is-wait is-clickable", text: t("{n} 等你", { n: folder.counts.waiting }), attr: { type: "button", title: t("打开待审批工作台") } })
      : badges.createSpan({ cls: "ad-projbadge is-wait", text: t("{n} 等你", { n: folder.counts.waiting }) });
    if (onOpenAttention) waitEl.onclick = (e) => { e.stopPropagation(); onOpenAttention(); };
  }
  if (folder.counts.error || folder.counts.limit) {
    const errText = t("{n} 异常", { n: folder.counts.error + folder.counts.limit });
    const errEl = onOpenAttention
      ? badges.createEl("button", { cls: "ad-projbadge is-error is-clickable", text: errText, attr: { type: "button", title: t("打开待审批工作台") } })
      : badges.createSpan({ cls: "ad-projbadge is-error", text: errText });
    if (onOpenAttention) errEl.onclick = (e) => { e.stopPropagation(); onOpenAttention(); };
  }
  badges.createSpan({ cls: "ad-projfolder__count", text: String(folder.totalCount) });

  const actions = head.createDiv({ cls: "ad-projgroup__actions" });
  if (onOpenTasks) {
    const tasksBtn = actions.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs",
      attr: { type: "button", "aria-label": t("打开项目任务看板"), title: t("打开项目任务看板") },
    });
    setLucide(tasksBtn.createSpan({ cls: "ad-iconbtn__icon" }), "kanban");
    tasksBtn.onclick = (e) => { e.stopPropagation(); onOpenTasks(); };
  }
  if (onOpenNote) {
    const label = notePath ? t("打开项目笔记") : t("绑定项目笔记");
    const noteBtn = actions.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs",
      attr: { type: "button", "aria-label": label, title: notePath ? `${label} · ${notePath}` : label },
    });
    setLucide(noteBtn.createSpan({ cls: "ad-iconbtn__icon" }), notePath ? "file-text" : "file-plus");
    noteBtn.onclick = (e) => { e.stopPropagation(); onOpenNote(); };
  }
  const canContinue = typeof delegation?.canContinueSession === "function" ? delegation.canContinueSession : p.canContinueSession;
  const latest = (folder.sessions || []).find((s) => canContinue?.(s));
  if (latest && delegation?.openFollowUp) {
    const contBtn = actions.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs",
      attr: { type: "button", "aria-label": t("继续最近会话"), title: t("继续最近会话") },
    });
    setLucide(contBtn.createSpan({ cls: "ad-iconbtn__icon" }), "corner-down-right");
    contBtn.onclick = (e) => {
      e.stopPropagation();
      delegation.openFollowUp(latest, { title: latest.title || displayName });
    };
  }
  const hasDir = Boolean(!folder.isStandalone && !folder.remoteHost && folder.cwd && p.openProjectFolder);
  const hasStop = Boolean(folder.activeJobIds?.length && p.cancelProjectJobs);
  if (hasDir || hasStop || onSyncMirrors || onEditRemark) {
    const moreBtn = actions.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs",
      attr: { type: "button", "aria-label": t("更多项目操作"), title: t("更多项目操作") },
    });
    setLucide(moreBtn.createSpan({ cls: "ad-iconbtn__icon" }), "ellipsis");
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      const menu = new Menu();
      if (onEditRemark) menu.addItem((it) => it.setTitle(t("编辑项目规则")).setIcon("file-code").onClick(onEditRemark));
      if (onPin) {
        menu.addItem((it) => it.setTitle(pinned ? t("取消置顶") : t("置顶项目")).setIcon(pinned ? "pin-off" : "pin").onClick(onPin));
        const addPriorities = (target) => {
          for (const level of priorities) {
            target.addItem((it) => {
              it.setTitle(level ? t("优先级 {level}", { level }) : t("无优先级"));
              it.setChecked?.(level === priority);
              it.onClick(() => onPriority(level));
            });
          }
        };
        menu.addItem((it) => {
          it.setTitle(t("设置优先级")).setIcon("flag");
          const submenu = it.setSubmenu?.();
          if (submenu) addPriorities(submenu);
          else it.onClick(() => {
            const priorityMenu = new Menu();
            addPriorities(priorityMenu);
            priorityMenu.showAtMouseEvent(e);
          });
        });
      }
      if (onResetOrder) menu.addItem((it) => it.setTitle(t("恢复最近活动排序")).setIcon("rotate-ccw").onClick(onResetOrder));
      if (onBindNote) menu.addItem((it) => it.setTitle(t("更换绑定笔记")).setIcon("link").onClick(onBindNote));
      if (hasDir) {
        menu.addItem((it) => it.setTitle(t("打开本地目录")).setIcon("folder-open").onClick(() => p.openProjectFolder(folder.cwd)));
      }
      if (onSyncMirrors) {
        menu.addItem((it) => it.setTitle(t("同步今日会话镜像到项目笔记")).setIcon("link").onClick(onSyncMirrors));
      }
      if (hasStop) {
        menu.addItem((it) => it.setTitle(t("停止本项目的活跃任务")).setIcon("square").onClick(() => p.cancelProjectJobs(folder.id, folder.activeJobIds)));
      }
      if (onRemoveFolder) menu.addItem((it) => it.setTitle(t("从项目页移除")).setIcon("folder-minus").onClick(onRemoveFolder));
      menu.showAtMouseEvent(e);
    };
  }

  const previewText = goals
    ? `🎯 ${goals}`
    : (ruleSummary ? `${ruleFile ? `${ruleFile} · ` : ""}${ruleSummary}` : remark);
  const fullMetaTip = [goals && `Goals: ${goals}`, nonGoals && `Non-Goals: ${nonGoals}`, ruleSummary && `${ruleFile || t("规则")}: ${ruleSummary}`, remark].filter(Boolean).join("\n");
  if (previewText || refCount > 0) {
    if (!card._remark) {
      card._remark = card.createDiv({ cls: "ad-projfolder__remark" });
      if (card._body) card.insertBefore(card._remark, card._body);
    }
    card._remark.empty?.();
    if (previewText) card._remark.createSpan({ text: previewText });
    if (refCount > 0) card._remark.createSpan({ cls: "ad-projfolder__refs", text: `📎 ${refCount}` });
    card._remark.setAttribute?.("title", fullMetaTip || previewText);
  } else if (card._remark) {
    card._remark.remove();
    card._remark = null;
  }

  if (!collapsed) {
    if (!card._body) card._body = card.createDiv({ cls: "ad-projgroup__list" });
    const visible = (folder.sessions || []).slice(0, limit);
    if (!visible.length) {
      reconcileKeyed(card._body, [], { keyOf: () => "" });
      if (!card._empty) card._empty = card._body.createDiv({ cls: "ad-projfolder__empty", text: t("最近 {days} 天还没有会话", { days }) });
    } else {
      if (card._empty) { card._empty.remove?.(); card._empty = null; }
      reconcileKeyed(card._body, visible, {
        keyOf: (s) => `${s.agent}:${s.sid}`,
        create: (s) => createSessionCard(view, card._body, s, isActiveNowSession(s), 0, { inProjects: true }),
        update: (el, s) => updateSessionCard(view, el, s, isActiveNowSession(s), 0, { inProjects: true }),
      });
    }
    const more = Math.max(0, folder.totalCount - visible.length);
    if (more > 0) {
      if (!card._moreBtn) {
        card._moreBtn = card._body.createEl("button", { cls: "ad-linkbtn ad-projfolder__more", attr: { type: "button" } });
      }
      card._moreBtn.textContent = t("展开更多 (+{n})", { n: more });
      card._moreBtn.onclick = (e) => { e.stopPropagation(); onShowMore?.(); };
      card._body.appendChild(card._moreBtn);
    } else if (card._moreBtn) {
      card._moreBtn.remove?.();
      card._moreBtn = null;
    }
  } else if (card._body) {
    card._body.remove?.();
    card._body = null;
    card._empty = null;
    card._moreBtn = null;
  }
}
