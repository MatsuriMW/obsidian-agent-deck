// Honest 3-tier timestamp policy for tasks, sessions, and Dream memories.
// L0 pure leaf: zero internal src/ imports, zero regex lookbehind.
// Invariant: undated project-note tasks NEVER fall back to file.stat.mtime.

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/;
const LIST_LEAD_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const CHECKBOX_LEAD_RE = /^\[[^\r\n]\](?=[ \t]|$)[ \t]*/;
const BOLD_CLOCK_RE = /^\*\*(\d{1,2})[:：](\d{2})\*\*(?:\s|$)/;
const ROBOT_CLOCK_RE = /^🤖\s*(?:\*\*)?(\d{1,2})[:：](\d{2})(?:\*\*)?(?:\s*[-–—~～到至]\s*\d{1,2}[:：]\d{2})?(?:\s|$)/u;
const KEYWORD_LEAD_RE = /^(?:TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|IN-PROGRESS|CANCELLED|CANCELED|DELEGATED|SUSPENDED|TOREVIEW|HITLIMIT|WAITING|ERRORED|NEEDOK|PAUSED|QUEUED|FAILED|DOING|LATER|TODO|DONE|WAIT|NOW)(?=\s|$)\s*/i;

function parseClockPair(hourStr, minStr) {
  const h = Number(hourStr);
  const m = Number(minStr);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/**
 * Parse an explicit inline clock timestamp (`**HH:MM**` or `🤖 HH:MM[–HH:MM]`) from a Markdown task line.
 * Returns minutes since midnight (`0..1439`) or `null` when absent. Zero lookbehind.
 * @param {string} [raw]
 * @returns {number | null}
 */
export function extractInlineClockMinutes(raw = "") {
  let s = String(raw || "").trim();
  if (!s) return null;
  s = s.replace(LIST_LEAD_RE, "");
  s = s.replace(CHECKBOX_LEAD_RE, "");

  // Case 1: **HH:MM** before keyword (e.g. `- **09:30** DONE Ship`)
  let m = BOLD_CLOCK_RE.exec(s);
  if (m) return parseClockPair(m[1], m[2]);

  // Strip optional task keyword (e.g. `TODO`, `DOING`, `DONE`, `todo4AI`)
  s = s.replace(KEYWORD_LEAD_RE, "");

  // Case 2: **HH:MM** after keyword (e.g. `- DOING **14:05** Fix bug`)
  m = BOLD_CLOCK_RE.exec(s);
  if (m) return parseClockPair(m[1], m[2]);

  // Case 3: 🤖 HH:MM or 🤖 HH:MM–HH:MM (auto-logged session task line)
  m = ROBOT_CLOCK_RE.exec(s);
  if (m) return parseClockPair(m[1], m[2]);

  return null;
}

/**
 * Validate and extract a strict calendar `YYYY-MM-DD` prefix from a date or ISO timestamp string.
 * Rejects impossible calendar dates such as `2026-02-31`.
 * @param {string} [raw]
 * @returns {string}
 */
export function normalizeDateOnly(raw = "") {
  const s = String(raw || "").trim().replace(/^["']|["']$/g, "");
  const m = ISO_DATE_RE.exec(s);
  if (!m) return "";
  const y = Number(m[1]);
  const mon = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || mon < 1 || mon > 12 || d < 1 || d > 31) return "";
  const probe = new Date(y, mon - 1, d, 12, 0, 0, 0);
  if (probe.getFullYear() !== y || probe.getMonth() !== mon - 1 || probe.getDate() !== d) return "";
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Convert a validated `YYYY-MM-DD` day (with optional inline clock minutes and business-day cutoff)
 * to a local epoch millisecond timestamp. Day-only anchors sit at local noon (`12:00`) so timezone
 * offsets never shift them across calendar days; callers MUST check `tsPrecision === "day"` and
 * never display the noon anchor as a clock time.
 * @param {string} day
 * @param {{ clockMinutes?: number | null, dayCutoffHours?: number }} [opts]
 * @returns {number}
 */
export function dayAnchorToLocalMs(day = "", { clockMinutes = null, dayCutoffHours = 0 } = {}) {
  const norm = normalizeDateOnly(day);
  if (!norm) return 0;
  const y = Number(norm.slice(0, 4));
  const mon = Number(norm.slice(5, 7));
  const d = Number(norm.slice(8, 10));
  const cutoff = Number(dayCutoffHours);
  const cutoffMins = Number.isFinite(cutoff) && cutoff > 0 && cutoff < 24 ? Math.round(cutoff * 60) : 0;

  if (Number.isInteger(clockMinutes) && clockMinutes >= 0 && clockMinutes < 1440) {
    const h = Math.floor(clockMinutes / 60);
    const min = clockMinutes % 60;
    const base = new Date(y, mon - 1, d, h, min, 0, 0).getTime();
    return cutoffMins > 0 && clockMinutes < cutoffMins ? base + 86_400_000 : base;
  }
  return new Date(y, mon - 1, d, 12, 0, 0, 0).getTime();
}

/**
 * Arbitrate an honest task timestamp across exact, day-only, and undated tiers.
 * Never fabricates timestamps from file mtime.
 * @param {{
 *   linkedSessionLastAt?: number,
 *   linkedSessionStartedAt?: number,
 *   jobEndedAt?: number,
 *   jobStartedAt?: number,
 *   pathDay?: string,
 *   noteDate?: string,
 *   clockMinutes?: number | null,
 *   dayCutoffHours?: number,
 * }} [input]
 * @returns {{ eventTs: number, tsPrecision: "exact" | "day" | "none", tsSource: string, day: string }}
 */
export function resolveTaskTimestamp({
  linkedSessionLastAt = 0,
  linkedSessionStartedAt = 0,
  jobEndedAt = 0,
  jobStartedAt = 0,
  pathDay = "",
  noteDate = "",
  clockMinutes = null,
  dayCutoffHours = 0,
} = {}) {
  const pDay = normalizeDateOnly(pathDay);
  const nDay = normalizeDateOnly(noteDate);
  const effectiveDay = pDay || nDay;

  const sessionTs = Math.max(Number(linkedSessionLastAt) || 0, Number(linkedSessionStartedAt) || 0);
  const jobTs = Math.max(Number(jobEndedAt) || 0, Number(jobStartedAt) || 0);
  if (sessionTs > 0 || jobTs > 0) {
    const useSession = sessionTs >= jobTs;
    return {
      eventTs: useSession ? sessionTs : jobTs,
      tsPrecision: "exact",
      tsSource: useSession ? "session" : "job",
      day: effectiveDay,
    };
  }

  if (effectiveDay && Number.isInteger(clockMinutes) && clockMinutes >= 0 && clockMinutes < 1440) {
    return {
      eventTs: dayAnchorToLocalMs(effectiveDay, { clockMinutes, dayCutoffHours }),
      tsPrecision: "exact",
      tsSource: "inline-clock",
      day: effectiveDay,
    };
  }

  if (pDay) {
    return {
      eventTs: dayAnchorToLocalMs(pDay),
      tsPrecision: "day",
      tsSource: "journal-day",
      day: pDay,
    };
  }

  if (nDay) {
    return {
      eventTs: dayAnchorToLocalMs(nDay),
      tsPrecision: "day",
      tsSource: "note-date",
      day: nDay,
    };
  }

  return {
    eventTs: 0,
    tsPrecision: "none",
    tsSource: "none",
    day: "",
  };
}

/**
 * Resolve a Dream memory entry's honest day-precision timestamp, prioritizing `eventDate`.
 * @param {Record<string, any>} [entry]
 * @returns {{ eventTs: number, tsPrecision: "day" | "none", tsSource: string, day: string }}
 */
export function resolveMemoryTimestamp(entry = {}) {
  const candidates = [
    ["event-date", entry?.eventDate],
    ["memory-date", entry?.date],
    ["verified-at", entry?.verifiedAt],
    ["status-at", entry?.statusAt],
  ];
  for (const [source, raw] of candidates) {
    const day = normalizeDateOnly(raw);
    if (day) {
      return {
        eventTs: dayAnchorToLocalMs(day),
        tsPrecision: "day",
        tsSource: source,
        day,
      };
    }
  }
  return { eventTs: 0, tsPrecision: "none", tsSource: "none", day: "" };
}
