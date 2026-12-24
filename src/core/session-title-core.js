// Pure L0 session-title classification, sanitization, and unified resolution.
// Zero internal imports: shared across adapters, journal sync, cards, menubar, board, ruler, and dashboard.

const PLACEHOLDER_CLIENT_TITLES = new Set([
  "new session",
  "new chat",
  "new thread",
  "new agent",
  "new maker",
  "side chat",
  "untitled",
  "新对话",
  "未命名会话",
  "豆包",
]);
const PLACEHOLDER_CLIENT_TITLE_RE = /^new (?:session|chat|thread)\s*[-–—]\s*\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?$/i;
const NOISE_PATH_BASE_RE = /^(?:[a-zA-Z]-Users-|-(?:Users|home|var|tmp)-|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.[a-z0-9]+)?$|[0-9a-f]{24,}(?:\.[a-z0-9]+)?$|\d{4}-\d{2}-\d{2}(?:[-_T]\d{2}[-:]\d{2}(?:[-:]\d{2})?)?$)/i;
const SESSION_PATH_TOKEN_RE = /(?:@?(?:\/Users\/|~\/)|@(?:[A-Za-z]:(?:\\|\/(?!\/)))|(^|[^A-Za-z0-9])(?:[A-Za-z]:(?:\\|\/(?!\/))))(?:[^\s，,。；;）)]|\\ )+/g;

export function stripSessionPathTokens(text) {
  return String(text || "").replace(SESSION_PATH_TOKEN_RE, (_, prefix = "") => `${prefix} `);
}

function clipTitle(s, max = 60) {
  const clean = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  return max > 0 && clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

export function isPlaceholderClientTitle(title) {
  const s = String(title || "").replace(/\s+/g, " ").trim().toLowerCase();
  return !s || PLACEHOLDER_CLIENT_TITLES.has(s) || PLACEHOLDER_CLIENT_TITLE_RE.test(s);
}

export function isNoisePathBase(name = "") {
  const s = String(name || "").trim();
  return !s || NOISE_PATH_BASE_RE.test(s);
}

export function fallbackSessionPromptTitle(text = "", { max = 60 } = {}) {
  const segments = String(text || "").split(" / ").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!segments.length) return "";
  let allPathOrHexOnly = true;
  for (const seg of segments) {
    const cleaned = stripSessionPathTokens(seg).replace(/\s+/g, " ").trim();
    if (cleaned && !/^[0-9a-f]{24,}$/i.test(cleaned)) {
      allPathOrHexOnly = false;
      return clipTitle(cleaned, max);
    }
  }
  for (const seg of segments) {
    const match = new RegExp(SESSION_PATH_TOKEN_RE.source).exec(seg);
    const hit = match ? match[0].slice((match[1] || "").length) : "";
    const base = hit.replace(/^@/, "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";
    if (base && !isNoisePathBase(base)) return clipTitle(base, max);
  }
  return allPathOrHexOnly ? "" : clipTitle(segments[0], max);
}

export function resolveNativeClientTitle(
  usage,
  sid,
  session = null,
  metaOverride = null,
  { preferUsage = false } = {},
) {
  const meta = metaOverride || (sid ? usage?.meta?.get?.(sid) : null);
  const custom = Boolean(usage?.customTitles?.has?.(sid) || meta?.customTitle || session?.customTitle);
  const hasClient = custom || Boolean(
    usage?.hasClientTitle?.(sid)
    || usage?.clientTitles?.has?.(sid)
    || meta?.clientTitle
    || session?.clientTitle,
  );
  if (!hasClient) return { title: "", custom: false };
  const usageFirst = usage?.titles?.get?.(sid) || meta?.title || session?.title || "";
  const raw = String(
    preferUsage
      ? usageFirst
      : (((session?.clientTitle || session?.customTitle) && session?.title)
        ? session.title
        : usageFirst),
  ).replace(/\s+/g, " ").trim().slice(0, 120);
  if (!raw || (!custom && isPlaceholderClientTitle(raw))) return { title: "", custom: false };
  return { title: raw, custom };
}

export function resolveSessionDisplayTitle(
  session,
  { usage = null, meta = null, autoTitles = null, cachedTitle = "", fallbackPrompt = "", fallback = "", max = 60, preferUsage = false } = {},
) {
  const sid = String(session?.sid || session?.sessionId || "").trim();
  const resolvedMeta = meta || (sid ? usage?.meta?.get?.(sid) : null) || null;
  const { title: nativeTitle } = resolveNativeClientTitle(usage, sid, session, resolvedMeta, { preferUsage });
  if (nativeTitle) return clipTitle(nativeTitle, max);

  const cached = String(cachedTitle || (sid ? autoTitles?.[sid]?.title : "") || "").replace(/\s+/g, " ").trim();
  if (cached && !isPlaceholderClientTitle(cached)) return clipTitle(cached, max);

  for (const rawTitle of [session?.title, resolvedMeta?.title]) {
    const clean = String(rawTitle || "").replace(/\s+/g, " ").trim();
    if (!clean || isPlaceholderClientTitle(clean)) continue;
    const normalized = fallbackSessionPromptTitle(clean, { max });
    if (normalized) return normalized;
  }

  for (const rawPrompt of [session?.text, resolvedMeta?.text, fallbackPrompt]) {
    const normalized = fallbackSessionPromptTitle(rawPrompt, { max });
    if (normalized) return normalized;
  }

  const step = String(session?.step || resolvedMeta?.step || "").replace(/\s+/g, " ").trim();
  if (step) return clipTitle(step, max);

  const fb = String(fallback || "").trim();
  return fb ? clipTitle(fb, max) : "";
}
