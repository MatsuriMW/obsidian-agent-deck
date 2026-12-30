// Chart & visualization renderers for the Agent Deck sidebar view.

import { AGENTS, AGENT_ORDER, fmtMin, dayMinute, startOfDay } from "../../constants.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { withEffectiveDayCutoff } from "../../journal/spiral-compat.js";

export function renderDayTimeline(plugin, parent, today) {
  const ctx = resolveKernelContext(plugin);
  const effectiveCfg = withEffectiveDayCutoff(ctx.host.app, ctx.host.settings, ctx.tracking?._standaloneDayCutoff);
  const start = startOfDay(Date.now(), effectiveCfg);
  const nowMin = dayMinute(Date.now(), effectiveCfg);
  const cutoffMin = Math.round((Number(effectiveCfg.dayCutoff) || 0) * 60);
  const first = Math.min(...(today.segs || []).map((s) => s[0]), nowMin);
  const from = Math.floor(first / 60) * 60;
  const to = Math.max(Math.ceil(nowMin / 60) * 60, from + 180);
  const span = to - from;
  const clock = (m) => {
    const d = new Date(start + m * 60000);
    const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
    return m + cutoffMin >= 1440 ? `+1 ${hm}` : hm;
  };
  const box = parent.createDiv({ cls: "ad-day" });
  const lanes = [
    ...AGENT_ORDER,
    ...Object.keys(today.by || {}).filter((id) => !AGENT_ORDER.includes(id)),
  ].filter((id) => today.by?.[id] && (today.by[id].segs || []).length);
  for (const id of lanes) {
    const a = AGENTS[id] || { name: id, color: "var(--ad-accent, var(--interactive-accent))" };
    const lane = box.createDiv({ cls: "ad-day__lane", attr: { "aria-label": `${a.name} ${fmtMin(today.by[id].wall)}` } });
    for (const [s, e] of today.by[id].segs) {
      const seg = lane.createDiv({ cls: "ad-day__seg" });
      seg.style.left = `${((s - from) / span) * 100}%`;
      seg.style.width = `${(Math.max(e - s, 2) / span) * 100}%`;
      seg.style.background = a.color;
      seg.title = `${a.name} ${clock(s)}–${clock(e)}`;
    }
  }
  const now = box.createDiv({ cls: "ad-day__now" });
  now.style.left = `${((nowMin - from) / span) * 100}%`;
  const ticks = box.createDiv({ cls: "ad-day__ticks" });
  ticks.createSpan({ text: clock(from) });
  ticks.createSpan({ text: clock(Math.round((from + to) / 2)) });
  ticks.createSpan({ text: t("现在") });
}

export function renderTopProjects(parent, today) {
  const merged = new Map();
  for (const [rawName, v] of Object.entries(today.proj || {})) {
    if (!v || v.min < 1) continue;
    const trimmed = String(rawName || "").trim();
    const label = (!trimmed || trimmed === "?") ? t("自由对话") : trimmed;
    const prev = merged.get(label);
    if (prev) prev.min += v.min;
    else merged.set(label, { min: v.min });
  }
  const rows = [...merged.entries()].sort((a, b) => b[1].min - a[1].min).slice(0, 3);
  if (!rows.length) return;
  const max = rows[0][1].min;
  const box = parent.createDiv({ cls: "ad-projs" });
  for (const [name, v] of rows) {
    const row = box.createDiv({ cls: "ad-proj" });
    row.setAttr("title", t("{project} · 今天 {time}", { project: name, time: fmtMin(v.min) }));
    row.createSpan({ cls: "ad-proj__name", text: name });
    const bar = row.createDiv({ cls: "ad-proj__bar" });
    bar.createDiv({ cls: "ad-proj__fill" }).style.width = `${(v.min / max) * 100}%`;
    row.createSpan({ cls: "ad-proj__min", text: fmtMin(v.min) });
  }
}

export function renderSparkline(plugin, parent, agent) {
  const ctx = resolveKernelContext(plugin);
  const effectiveCfg = withEffectiveDayCutoff(ctx.host.app, ctx.host.settings, ctx.tracking?._standaloneDayCutoff);
  const days = ctx.tracking.store.range(14, effectiveCfg);
  const vals = days.map((d) => (d.by && d.by[agent] ? d.by[agent].wall : 0));
  const max = Math.max(1, ...vals);
  const w = 120, h = 26, gap = 2, bw = (w - gap * (vals.length - 1)) / vals.length;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("class", "ad-spark__svg");
  vals.forEach((v, i) => {
    const bh = v ? Math.max(2, (v / max) * (h - 3)) : 1.5;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", String(i * (bw + gap)));
    r.setAttribute("y", String(h - bh));
    r.setAttribute("width", String(bw));
    r.setAttribute("height", String(bh));
    r.setAttribute("rx", "1.2");
    r.setAttribute("fill", v ? "var(--ad-agent)" : "var(--background-modifier-border)");
    r.setAttribute("opacity", v ? "0.85" : "0.5");
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = `${days[i].key} · ${fmtMin(v)}`;
    r.appendChild(title);
    svg.appendChild(r);
  });
  parent.appendChild(svg);
}

export function usageLegendAgentIds(plugin) {
  const ctx = resolveKernelContext(plugin);
  const hidden = new Set(Array.isArray(ctx.host.settings?.ui?.agentCards?.hidden) ? ctx.host.settings.ui.agentCards.hidden : []);
  const isEnabled = (id) => (typeof ctx.tracking?.agentEnabled === "function" ? ctx.tracking.agentEnabled(id) : true);
  return AGENT_ORDER.filter((id) => !hidden.has(id) && isEnabled(id));
}

export function renderUsageBars(plugin, parent, { legendIds } = {}) {
  const ctx = resolveKernelContext(plugin);
  const effectiveCfg = withEffectiveDayCutoff(ctx.host.app, ctx.host.settings, ctx.tracking?._standaloneDayCutoff);
  const days = ctx.tracking.store.range(14, effectiveCfg);
  const max = Math.max(1, ...days.map((d) => d.wall || 0));
  const box = parent.createDiv({ cls: "ad-bars" });
  for (const d of days) {
    const col = box.createDiv({ cls: "ad-bar" });
    const stack = col.createDiv({ cls: "ad-bar__stack" });
    const total = d.wall || 0;
    if (total) {
      const agents = AGENT_ORDER.filter((id) => d.by && d.by[id] && d.by[id].wall > 0);
      for (const id of agents) {
        const a = AGENTS[id];
        const seg = stack.createDiv({ cls: "ad-bar__seg" });
        seg.style.height = `${((d.by[id].wall || 0) / max) * 100}%`;
        seg.style.background = a.color;
        seg.title = `${d.key} · ${a.name} ${fmtMin(d.by[id].wall)}`;
      }
    } else {
      stack.createDiv({ cls: "ad-bar__zero" });
    }
    col.createDiv({ cls: "ad-bar__label", text: d.key.slice(5).replace("_", "/") });
  }
  const ids = (Array.isArray(legendIds) ? legendIds : usageLegendAgentIds(plugin)).filter((id) => AGENTS[id]);
  if (!ids.length) return;
  const legend = parent.createDiv({ cls: "ad-legend" });
  for (const id of ids) {
    const a = AGENTS[id];
    const item = legend.createSpan({ cls: "ad-legend__item" });
    item.createSpan({ cls: "ad-legend__dot" }).style.background = a.color;
    item.createSpan({ text: a.short });
  }
}
