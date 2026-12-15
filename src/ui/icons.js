// Obsidian UI icons: the agent marks use the official app icons; every
// other glyph stays Lucide.
import { setIcon } from "obsidian";
import { AGENT_IMAGES } from "../agent-assets.js";

// Fallback glyphs (used only if an image asset is ever missing).
export const AGENT_ICONS = {
  claude: "asterisk",
  codex: "square-terminal",
  workbuddy: "users",
  dsh: "brain-circuit",
  antigravity: "sparkles",
  opencode: "square-terminal",
  qoder: "circle-dot",
  cursor: "mouse-pointer-click",
  trae: "sparkles",
  grokbot: "bot",
  t3code: "code-2",
  cindy: "bot",
  muse: "sparkles",
  kimicode: "code-2",
  doubaowork: "briefcase",
  gemini: "sparkles",
  orca: "layers",
  chatcut: "film",
};

export const STATE_ICONS = {
  run: "loader-circle",
  starting: "hourglass",
  wait: "hand",
  quiet: "clock",
  queued: "hourglass",
  "needs-approval": "hand",
  error: "triangle-alert",
  limit: "triangle-alert",
  done: "check",
  cancelled: "circle-x",
  idle: "circle-dot",
  recent: "history",
};

const SVG_NS = "http://www.w3.org/2000/svg";
const BROOM_PATHS = [
  "m16 22-1-4",
  "M19 13.99a1 1 0 0 0 1-1V12a2 2 0 0 0-2-2h-3a1 1 0 0 1-1-1V4a2 2 0 0 0-4 0v5a1 1 0 0 1-1 1H6a2 2 0 0 0-2 2v.99a1 1 0 0 0 1 1",
  "M5 14h14l1.973 6.767A1 1 0 0 1 20 22H4a1 1 0 0 1-.973-1.233z",
  "m8 22 1-4",
];

export function setLucide(el, name, cls = "") {
  if (!el) return el;
  el.textContent = "";
  try { setIcon(el, name); }
  catch { el.textContent = ""; }
  el.classList.add("ad-icon");
  if (cls) el.classList.add(cls);
  return el;
}

export function setBroomIcon(el, cls = "") {
  setLucide(el, "brush-cleaning", cls);
  if (!el || el.childNodes?.length || typeof el.ownerDocument?.createElementNS !== "function") return el;
  const svg = el.ownerDocument.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "svg-icon lucide-brush-cleaning");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of BROOM_PATHS) {
    const path = el.ownerDocument.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  el.appendChild(svg);
  return el;
}

// 官方 App 图标：装了哪个 Agent 就把哪个 App 的 icon 贴上去（PNG 以 data URI 编进 main.js）。
// 找不到图才退回原来的 Lucide 字形。
export function agentIcon(el, agent, cls = "") {
  if (!el) return el;
  const src = AGENT_IMAGES[agent];
  if (!src) return setLucide(el, AGENT_ICONS[agent] || AGENT_ICONS.claude, cls);
  el.textContent = "";
  const img = el.ownerDocument.createElement("img");
  img.src = src;
  img.alt = "";
  img.decoding = "async";
  img.draggable = false;
  img.className = "ad-agentimg" + (cls ? ` ${cls}` : "");
  el.appendChild(img);
  el.classList.add("ad-icon", "ad-glyph--img");
  return el;
}

export function stateIcon(el, state, cls = "") {
  return setLucide(el, STATE_ICONS[state] || STATE_ICONS.idle, cls);
}
