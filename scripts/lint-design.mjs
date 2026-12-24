import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as espree from "espree";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SUPPRESS_RE = /\/\*\s*design-lint-disable-next-line\s+([a-z0-9-]+)(?:\s+--\s*(.*?))?\s*\*\//gi;

export const AGENT_DECK_DESIGN_CONFIG = {
  cssDir: "src/styles",
  jsDir: "src",
  ignoreFiles: new Set(["index.css"]),
  tokenFiles: new Set([
    "base/tokens.css",
    "views/editor.css",
    "views/keyword.css",
    "views/memory-graph.css",
    "views/review.css",
  ]),
  fontFamilyAllowFiles: new Set(["base/tokens.css"]),
  backdropAllowFiles: new Set(["views/memory-graph.css"]),
  gradientTextAllowFiles: new Set(["views/keyword.css"]),
  scopedRootRules: {
    "views/settings.css": ".ad-settings",
    "views/settings-agents.css": ".ad-settings",
    "views/settings-tabs.css": ".ad-settings",
    "base/inline-note.css": ".ad-",
  },
  forbidRootFiles: new Set([
    "base/tokens.css",
    "base/pills.css",
    "base/inline-note.css",
  ]),
  importantAllowFiles: new Set(["base/motion.css"]),
  importantCaps: {
    "base/inline-note.css": 1, // hidden projection view toggle
    "views/keyword.css": 1, // prefers-reduced-motion override
    "views/memory-graph.css": 1, // prefers-reduced-motion override
  },
  edgeHighlightCaps: {
    "base/buttons.css": 1, // star active text-shadow glow
  },
  uppercaseCaps: {
    "base/pills.css": 1, // .ad-badge
    "views/keyword.css": 1, // TODOseq uppercase keyword parity
  },
  gradientCaps: {
    "base/buttons.css": 1, // .ad-btn--cta shimmer
    "base/controls.css": 3, // effort/model selector highlights
    "base/forms.css": 2, // select chevron arrows
    "views/sidebar.css": 5, // ambient header backdrop & focus glow
    "views/sidebar-cards.css": 3, // agent soft tint on cards
    "views/editor.css": 2, // running progress bar sweep
    "views/keyword.css": 1, // TODOseq gradient keyword parity
  },
  chromaticColorCaps: {
    "base/buttons.css": 1, // star glow text-shadow
    "base/controls.css": 4, // muted sand/violet controls
    "views/sidebar.css": 4, // ambient header radial glow + fly ghost shadow
    "views/memory-graph.css": 1, // canvas error ring border
    "views/memory-board.css": 2, // .ad-mem-review__conflicts alert tint
  },
};

function walkFiles(dir, ext, baseDir = dir, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(abs, ext, baseDir, out);
    } else if (ent.name.endsWith(ext)) {
      const rel = path.relative(baseDir, abs).replace(/\\/g, "/");
      out[rel] = fs.readFileSync(abs, "utf8");
    }
  }
  return out;
}

/**
 * Collect line-indexed inline suppressions:
 *   /* design-lint-disable-next-line <rule-id> -- <non-empty reason> *\/
 */
export function parseSuppressions(source) {
  const suppressions = new Map();
  const missingReasons = [];
  const lines = String(source || "").split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    SUPPRESS_RE.lastIndex = 0;
    let m;
    while ((m = SUPPRESS_RE.exec(lines[idx])) !== null) {
      const ruleId = m[1].toLowerCase();
      const reason = (m[2] || "").trim();
      if (!reason) {
        missingReasons.push({ line: lineNum, ruleId });
        continue;
      }
      const targetLine = lineNum + 1;
      if (!suppressions.has(targetLine)) suppressions.set(targetLine, new Set());
      suppressions.get(targetLine).add(ruleId);
    }
  }
  return { suppressions, missingReasons };
}

/**
 * Strip CSS comments while preserving line breaks so line numbers remain exact.
 */
export function stripCssCommentsPreserveLines(source) {
  let out = "";
  let inString = null;
  const s = String(source || "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i++;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = s.indexOf("*/", i + 2);
      const stop = end === -1 ? s.length : end + 2;
      const chunk = s.slice(i, stop);
      out += chunk.replace(/[^\n]/g, " ");
      i = stop - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Extract CSS property declarations across multiline values, CSS nesting, and @media blocks.
 * Tracks `inPrintMedia` and `inReducedMotion` context per declaration.
 */
export function extractCssDeclarations(source) {
  const clean = stripCssCommentsPreserveLines(source);
  const decls = [];
  const blockStack = [];
  let line = 1;
  let inString = null;
  let parenDepth = 0;
  let stmtStartLine = 1;
  let buf = "";

  const flushDecl = () => {
    const trimmed = buf.trim();
    buf = "";
    if (!trimmed || trimmed.startsWith("@")) return;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) return;
    const prop = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (!/^(?:--[a-zA-Z0-9_-]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/.test(prop)) return;
    const propLower = prop.toLowerCase();
    const frame = blockStack[blockStack.length - 1];
    const duplicateInBlock = Boolean(frame && !frame.isAtRule && frame.seenProps.has(propLower));
    if (frame && !frame.isAtRule) frame.seenProps.add(propLower);
    decls.push({
      prop: propLower,
      value,
      line: stmtStartLine,
      inPrintMedia: blockStack.some((b) => b.isPrint),
      inReducedMotion: blockStack.some((b) => b.isReducedMotion),
      duplicateInBlock,
    });
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "\n") line++;

    if (inString) {
      buf += ch;
      if (ch === "\\" && i + 1 < clean.length) {
        const next = clean[++i];
        if (next === "\n") line++;
        buf += next;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (!buf.trim()) stmtStartLine = line;
      inString = ch;
      buf += ch;
      continue;
    }

    if (ch === "(") {
      if (!buf.trim()) stmtStartLine = line;
      parenDepth++;
      buf += ch;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      buf += ch;
      continue;
    }

    if (parenDepth === 0 && (ch === ";" || ch === "{" || ch === "}")) {
      if (ch === ";") {
        flushDecl();
      } else if (ch === "{") {
        const header = buf.trim();
        buf = "";
        blockStack.push({
          isAtRule: header.startsWith("@"),
          isPrint: /^@media\b/i.test(header) && /\bprint\b/i.test(header),
          isReducedMotion: /^@media\b/i.test(header) && /prefers-reduced-motion\s*:\s*reduce/i.test(header),
          seenProps: new Set(),
        });
      } else {
        flushDecl();
        blockStack.pop();
      }
      stmtStartLine = line;
      continue;
    }

    if (!buf.trim() && !/\s/.test(ch)) {
      stmtStartLine = line;
    }
    buf += ch;
  }
  flushDecl();
  return decls;
}

/**
 * Replace `var(--token, fallback...)` with `var(--token)` using balanced parens.
 */
export function stripVarFallbacks(value) {
  const s = String(value || "");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const m = /^var\(\s*(--[a-zA-Z0-9_-]+)/i.exec(rest);
    if (!m) {
      out += s[i++];
      continue;
    }
    let depth = 0;
    let end = i;
    let inStr = null;
    for (; end < s.length; end++) {
      const c = s[end];
      if (inStr) {
        if (c === "\\" && end + 1 < s.length) end++;
        else if (c === inStr) inStr = null;
      } else if (c === '"' || c === "'") {
        inStr = c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")") {
        depth--;
        if (depth === 0) {
          end++;
          break;
        }
      }
    }
    out += `var(${m[1]})`;
    i = end;
  }
  return out;
}

function splitTopLevelComma(str) {
  const parts = [];
  let depth = 0;
  let inStr = null;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (ch === "\\" && i + 1 < str.length) i++;
      else if (ch === inStr) inStr = null;
    } else if (ch === '"' || ch === "'") {
      inStr = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (ch === "," && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractDropShadowArgs(value) {
  const s = String(value || "");
  const out = [];
  const re = /drop-shadow\(/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    let inStr = null;
    for (; i < s.length && depth > 0; i++) {
      const c = s[i];
      if (inStr) {
        if (c === "\\" && i + 1 < s.length) i++;
        else if (c === inStr) inStr = null;
      } else if (c === '"' || c === "'") {
        inStr = c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")") {
        depth--;
      }
    }
    if (depth === 0) out.push(s.slice(m.index + m[0].length, i - 1).trim());
  }
  return out;
}

const CSS_INHERIT_KEYWORD_RE = /^(?:inherit|unset|revert|revert-layer|initial)$/i;
const FONT_SHORTHAND_KEYWORD_RE = /^(?:inherit|unset|revert|revert-layer|initial|caption|icon|menu|message-box|small-caption|status-bar)$/i;
const SYSTEM_EMOJI_FONT_RE = /^['"]?(?:Apple Color Emoji|Segoe UI Emoji|Segoe UI Symbol|Noto Color Emoji|Twemoji Mozilla|EmojiOne Color)['"]?$/i;

function isPureVarOrKeywordFont(value, isShorthand = false) {
  const clean = value.replace(/\s*!important\s*$/i, "").trim();
  if (!clean) return true;
  if ((isShorthand ? FONT_SHORTHAND_KEYWORD_RE : CSS_INHERIT_KEYWORD_RE).test(clean)) return true;
  if (isShorthand) {
    const withoutVars = stripVarFallbacks(clean).replace(/var\([^)]*\)/gi, "").trim();
    const strippedUnits = withoutVars.replace(/(?<=\d)(?:px|rem|em|pt|ex|ch|vw|vh|vmin|vmax|lh)\b|\b(?:normal|italic|oblique|bold|bolder|lighter|small-caps)\b/gi, "");
    return /^[0-9.\s/%a-z-]+$/i.test(withoutVars) && !/[a-z]{2,}/i.test(strippedUnits);
  }
  const parts = splitTopLevelComma(clean);
  if (!parts.length) return false;
  const isVar = (p) => /^var\(\s*--[a-zA-Z0-9_-]+(?:\s*,[\s\S]*)?\)$/i.test(p);
  return isVar(parts[0]) && parts.every((part) => isVar(part) || SYSTEM_EMOJI_FONT_RE.test(part));
}

function isNeutralWhiteOrBlackColorFn(fnText) {
  return /^rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)(?:\s*,[^)]+)?\)$/i.test(fnText)
    || /^rgba?\(\s*(?:0\s+0\s+0|255\s+255\s+255)(?:\s*\/[^)]+)?\)$/i.test(fnText);
}

function isWhiteSpecularColor(text) {
  return /#fff(?:f|[0-9a-f]{3}|[0-9a-f]{5})?\b|\bwhite\b|rgba?\(\s*255\s*[,\s]\s*255\s*[,\s]\s*255\b|hsla?\(\s*0(?:deg)?\s*[,\s]\s*0%\s*[,\s]\s*100%\b/i.test(text);
}

function isDarkShadowColor(text) {
  return /#000(?:000)?\b|\bblack\b|rgba?\(\s*0\s*[,\s]\s*0\s*[,\s]\s*0\b|var\(--text-normal/i.test(text);
}

function stripBalancedColorFns(str) {
  const s = String(str || "");
  const fnRe = /\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color-mix|color)\(/gi;
  let out = "";
  let pos = 0;
  let m;
  while ((m = fnRe.exec(s)) !== null) {
    if (m.index < pos) continue;
    out += s.slice(pos, m.index);
    let i = m.index + m[0].length - 1;
    let depth = 0;
    let inStr = null;
    for (; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (c === "\\" && i + 1 < s.length) i++;
        else if (c === inStr) inStr = null;
      } else if (c === '"' || c === "'") {
        inStr = c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")") {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    pos = i;
    fnRe.lastIndex = i;
  }
  return out + s.slice(pos);
}

function checkShadowLayerForSlop(layer, propLabel = "box-shadow") {
  const trimmed = layer.trim();
  if (!trimmed || /^(?:none|inherit|initial|unset)$/i.test(trimmed)) return null;
  const stripped = stripVarFallbacks(trimmed).replace(/var\([^)]*\)/gi, "").trim();
  if (!stripped) return null;

  const isInset = /\binset\b/i.test(stripped);
  if (isInset) {
    if (isWhiteSpecularColor(trimmed)) {
      return `specular white inset highlight in ${propLabel}`;
    }
    const isTop1pxRim = /\binset\s+0(?:px)?\s+1px\b|\b0(?:px)?\s+1px\s+0?\b.*\binset\b/i.test(stripped);
    if (isTop1pxRim && !isDarkShadowColor(trimmed)) {
      return `1px top inset highlight in ${propLabel}`;
    }
  }

  const nums = stripBalancedColorFns(stripped)
    .replace(/#[0-9a-fA-F]{3,8}\b|\b(?:inset|transparent|currentColor|white|black)\b/gi, "")
    .trim();
  const lenMatch = /^(-?\d*\.?\d+(?:px|rem|em)?)\s+(-?\d*\.?\d+(?:px|rem|em)?)\s+(\d*\.?\d+)(px|rem|em)\b/i.exec(nums);
  if (lenMatch) {
    const x = parseFloat(lenMatch[1]);
    const y = parseFloat(lenMatch[2]);
    const blur = parseFloat(lenMatch[3]);
    const unit = lenMatch[4].toLowerCase();
    if (x === 0 && y === 0 && (unit === "px" ? blur >= 6 : blur >= 0.375)) {
      return `centered ${blur}${unit} neon/ambient glow in ${propLabel}`;
    }
  }
  return null;
}

function isWideTracking(value) {
  const m = /^(\+?\d*\.?\d+|\.\d+)(em|rem|px)$/i.exec(value.replace(/\s*!important\s*$/i, "").trim());
  if (!m) return false;
  const num = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  return unit === "px" ? num >= 1.5 : num >= 0.08;
}

function hasChromaticLiteral(value) {
  const noVars = stripVarFallbacks(value);
  const hexes = noVars.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  for (const h of hexes) {
    if (!/^#(?:000|0000|000000|fff|ffff|ffffff)$/i.test(h)) return true;
  }
  const fns = noVars.match(/\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\([^)]*\)/gi) || [];
  for (const fn of fns) {
    if (!isNeutralWhiteOrBlackColorFn(fn)) return true;
  }
  return false;
}

const GRADIENT_RE = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/gi;
const BORDER_PROP_RE = /^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?$|^outline(?:-color)?$/;
const AT_GROUP_RE = /^@(?:media|container|supports|layer|document|scope)\b/i;

/**
 * Verify that top-level rule blocks (including rules inside @media/@container/@supports)
 * in a scoped stylesheet include `requiredSelector` in every comma-separated selector.
 */
function scanTopLevelCssHeaders(source, onHeader) {
  const clean = stripCssCommentsPreserveLines(source);
  const stack = [];
  let inString = null;
  let parenDepth = 0;
  let buf = "";
  let line = 1;
  let startLine = 1;

  const isTopScope = () => stack.every((kind) => kind === "at-group");

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "\n") line++;
    if (inString) {
      buf += ch;
      if (ch === "\\" && i + 1 < clean.length) {
        const next = clean[++i];
        if (next === "\n") line++;
        buf += next;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!buf.trim()) startLine = line;
      inString = ch;
      buf += ch;
      continue;
    }
    if (ch === "(") {
      if (!buf.trim()) startLine = line;
      parenDepth++;
      buf += ch;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      buf += ch;
      continue;
    }
    if (parenDepth === 0 && ch === "{") {
      const header = buf.trim();
      buf = "";
      if (header.startsWith("@")) {
        stack.push(AT_GROUP_RE.test(header) ? "at-group" : "at-leaf");
      } else {
        if (isTopScope() && header) onHeader(header, startLine);
        stack.push("rule");
      }
      startLine = line;
      continue;
    }
    if (parenDepth === 0 && ch === "}") {
      stack.pop();
      buf = "";
      startLine = line;
      continue;
    }
    if (parenDepth === 0 && ch === ";") {
      buf = "";
      startLine = line;
      continue;
    }
    if (!buf.trim() && !/\s/.test(ch)) startLine = line;
    buf += ch;
  }
}

export function checkScopedRootSelectors(source, requiredSelector, rel, suppressions, filePrefix = "src/styles/") {
  const errors = [];
  const ruleId = requiredSelector === ".ad-settings" ? "no-unscoped-settings-selector" : "no-unscoped-selector";
  const isPrefixScope = requiredSelector.endsWith("-");
  const escaped = requiredSelector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokenRe = isPrefixScope ? null : new RegExp(`${escaped}(?![a-zA-Z0-9_-])`);
  const matchesScope = (sel) => (isPrefixScope ? sel.includes(requiredSelector) : tokenRe.test(sel));
  scanTopLevelCssHeaders(source, (header, startLine) => {
    const set = suppressions?.get(startLine);
    if (set && (set.has(ruleId) || set.has("all"))) return;
    const bad = splitTopLevelComma(header).find((sel) => !matchesScope(sel));
    if (bad) {
      errors.push(`${filePrefix}${rel}:${startLine} [${ruleId}] Selector "${bad}" escapes "${requiredSelector}" scope.`);
    }
  });
  return errors;
}

const GLOBAL_ROOT_RE = /(?:^|[\s,+~>(]):root(?=$|[\s.:#[,)>+~])/i;

export function checkNoGlobalRootSelectors(source, rel, suppressions, filePrefix = "src/styles/") {
  const errors = [];
  scanTopLevelCssHeaders(source, (header, startLine) => {
    const set = suppressions?.get(startLine);
    if (set && (set.has("no-global-root-pollution") || set.has("all"))) return;
    const bad = splitTopLevelComma(header).find((sel) => GLOBAL_ROOT_RE.test(sel));
    if (bad) {
      errors.push(`${filePrefix}${rel}:${startLine} [no-global-root-pollution] Selector "${bad}" must not target :root; scope tokens to Agent Deck containers.`);
    }
  });
  return errors;
}

export function checkCssDesignRules(cssFilesByRel, config = AGENT_DECK_DESIGN_CONFIG, { filePrefix = "src/styles/" } = {}) {
  const errors = [];
  const counts = {
    edgeHighlight: new Map(),
    uppercase: new Map(),
    gradient: new Map(),
    chromatic: new Map(),
    important: new Map(),
  };

  const bump = (map, rel) => {
    const n = (map.get(rel) || 0) + 1;
    map.set(rel, n);
    return n;
  };

  for (const rel of Object.keys(cssFilesByRel).sort()) {
    if (config.ignoreFiles?.has(rel)) continue;
    const source = cssFilesByRel[rel];
    const { suppressions, missingReasons } = parseSuppressions(source);
    for (const mr of missingReasons) {
      errors.push(`${filePrefix}${rel}:${mr.line} [suppression-reason] design-lint-disable-next-line ${mr.ruleId} requires "-- <reason>".`);
    }

    const isSuppressed = (line, ruleId) => {
      const set = suppressions.get(line);
      return Boolean(set && (set.has(ruleId) || set.has("all")));
    };

    const requiredRoot = config.scopedRootRules?.[rel];
    if (requiredRoot) {
      errors.push(...checkScopedRootSelectors(source, requiredRoot, rel, suppressions, filePrefix));
    }
    if (config.forbidRootFiles?.has(rel)) {
      errors.push(...checkNoGlobalRootSelectors(source, rel, suppressions, filePrefix));
    }

    const decls = extractCssDeclarations(source);
    for (const { prop, value, line, inPrintMedia, inReducedMotion, duplicateInBlock } of decls) {
      const loc = `${filePrefix}${rel}:${line}`;

      // 1. no-literal-font-family (covers both `font-family` and `font` shorthand)
      if ((prop === "font-family" || prop === "font") && !config.fontFamilyAllowFiles?.has(rel)) {
        if (!isPureVarOrKeywordFont(value, prop === "font") && !isSuppressed(line, "no-literal-font-family")) {
          errors.push(`${loc} [no-literal-font-family] Hardcoded ${prop} "${value}". Inherit host font or use var(--ad-figure) / var(--font-monospace).`);
        }
      }

      // 2. no-edge-highlight-or-glow (box-shadow, text-shadow, filter drop-shadow, specular borders/outlines)
      if ((prop === "box-shadow" || prop === "text-shadow") && !isSuppressed(line, "no-edge-highlight-or-glow")) {
        for (const layer of splitTopLevelComma(value)) {
          const hit = checkShadowLayerForSlop(layer, prop);
          if (hit) {
            const cap = config.edgeHighlightCaps?.[rel] ?? 0;
            const n = bump(counts.edgeHighlight, rel);
            if (n > cap) {
              errors.push(`${loc} [no-edge-highlight-or-glow] Avoid ${hit} (cap ${cap}, got ${n}); use flat var(--ad-line) borders or soft directional shadows.`);
            }
            break;
          }
        }
      } else if ((prop === "filter" || prop === "-webkit-filter") && !isSuppressed(line, "no-edge-highlight-or-glow")) {
        for (const arg of extractDropShadowArgs(value)) {
          const hit = checkShadowLayerForSlop(arg, "drop-shadow()");
          if (hit) {
            const cap = config.edgeHighlightCaps?.[rel] ?? 0;
            const n = bump(counts.edgeHighlight, rel);
            if (n > cap) {
              errors.push(`${loc} [no-edge-highlight-or-glow] Avoid ${hit} (cap ${cap}, got ${n}); use flat var(--ad-line) borders or soft directional shadows.`);
            }
            break;
          }
        }
      } else if (BORDER_PROP_RE.test(prop)) {
        const strippedBorder = stripVarFallbacks(value);
        if (isWhiteSpecularColor(strippedBorder) && /(?:rgba?|hsla?)\(|#fff(?:[0-9a-f]{1,5})?\b/i.test(strippedBorder)) {
          if (!isSuppressed(line, "no-edge-highlight-or-glow")) {
            const cap = config.edgeHighlightCaps?.[rel] ?? 0;
            const n = bump(counts.edgeHighlight, rel);
            if (n > cap) {
              errors.push(`${loc} [no-edge-highlight-or-glow] Avoid white translucent specular border "${value}" (cap ${cap}, got ${n}); use var(--ad-line) or var(--background-modifier-border).`);
            }
          }
        }
      }

      // 3. no-uppercase-slop
      if (
        ((prop === "text-transform" && /\buppercase\b/i.test(value)) || (prop === "letter-spacing" && isWideTracking(value)))
        && !isSuppressed(line, "no-uppercase-slop")
      ) {
        const cap = config.uppercaseCaps?.[rel] ?? 0;
        const n = bump(counts.uppercase, rel);
        if (n > cap) {
          errors.push(`${loc} [no-uppercase-slop] Avoid uppercase/wide-tracked label styling (${prop}: ${value}; cap ${cap}, got ${n}).`);
        }
      }

      // 4. no-backdrop-filter
      if ((prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") && !/^\s*none\s*$/i.test(value)) {
        if (!config.backdropAllowFiles?.has(rel) && !isSuppressed(line, "no-backdrop-filter")) {
          errors.push(`${loc} [no-backdrop-filter] Avoid glassmorphism "${prop}: ${value}" outside allowlisted canvas HUD.`);
        }
      }

      // 5. no-gradient-text
      if ((prop === "background-clip" || prop === "-webkit-background-clip") && /\btext\b/i.test(value)) {
        if (!config.gradientTextAllowFiles?.has(rel) && !isSuppressed(line, "no-gradient-text")) {
          errors.push(`${loc} [no-gradient-text] Avoid gradient text clipping (${prop}: ${value}).`);
        }
      }

      // 6. no-decorative-gradient
      const isTokenProp = prop.startsWith("--") && config.tokenFiles?.has(rel);
      GRADIENT_RE.lastIndex = 0;
      const gradMatches = value.match(GRADIENT_RE);
      if (!isTokenProp && gradMatches && !isSuppressed(line, "no-decorative-gradient")) {
        const cap = config.gradientCaps?.[rel] ?? 0;
        let overflow = false;
        for (let k = 0; k < gradMatches.length; k++) {
          if (bump(counts.gradient, rel) > cap) overflow = true;
        }
        if (overflow) {
          errors.push(`${loc} [no-decorative-gradient] Decorative gradient exceeds cap (${cap}) for ${rel}; use solid var(--ad-surface) / color-mix().`);
        }
      }

      // 7. no-hardcoded-color
      if (!isTokenProp && !inPrintMedia && hasChromaticLiteral(value) && !isSuppressed(line, "no-hardcoded-color")) {
        const cap = config.chromaticColorCaps?.[rel] ?? 0;
        const n = bump(counts.chromatic, rel);
        if (n > cap) {
          errors.push(`${loc} [no-hardcoded-color] Hardcoded chromatic color in "${prop}: ${value}" (cap ${cap}, got ${n}); use --ad-* or Obsidian CSS variables.`);
        }
      }

      // 8. no-important-slop
      if (/!important\b/i.test(value) && !inPrintMedia && !inReducedMotion && !config.importantAllowFiles?.has(rel) && !isSuppressed(line, "no-important-slop")) {
        const cap = config.importantCaps?.[rel] ?? 0;
        const n = bump(counts.important, rel);
        if (n > cap) {
          errors.push(`${loc} [no-important-slop] Avoid !important in "${prop}: ${value}" (cap ${cap}, got ${n}); fix selector specificity instead.`);
        }
      }

      // 9. no-unsupported-css-feature
      if ((prop === "text-box-trim" || prop === "text-box-edge") && !isSuppressed(line, "no-unsupported-css-feature")) {
        errors.push(`${loc} [no-unsupported-css-feature] Avoid unsupported property "${prop}" (flagged by Obsidian CSS lint).`);
      }

      // 10. no-duplicate-property
      if (duplicateInBlock && !isSuppressed(line, "no-duplicate-property")) {
        errors.push(`${loc} [no-duplicate-property] Duplicate property "${prop}" in the same rule block.`);
      }
    }
  }

  return errors;
}

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  if (typeof node.type === "string") visit(node);
  for (const [key, val] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (val && typeof val === "object") walkAst(val, visit);
  }
}

function getStaticStringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    let out = "";
    for (let i = 0; i < node.quasis.length; i++) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
      if (i < node.expressions.length) {
        const exprVal = getStaticStringValue(node.expressions[i]);
        if (exprVal == null) return null;
        out += exprVal;
      }
    }
    return out;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = getStaticStringValue(node.left);
    if (left == null) return null;
    const right = getStaticStringValue(node.right);
    if (right == null) return null;
    return left + right;
  }
  return null;
}

function getPropertyKey(propNode, computed) {
  if (!propNode) return null;
  if (!computed && propNode.type === "Identifier") return propNode.name;
  return getStaticStringValue(propNode);
}

const JS_STYLE_PROP_TO_CSS = {
  fontFamily: "font-family",
  font: "font",
  textTransform: "text-transform",
  letterSpacing: "letter-spacing",
  backdropFilter: "backdrop-filter",
  webkitBackdropFilter: "-webkit-backdrop-filter",
  backgroundClip: "background-clip",
  webkitBackgroundClip: "-webkit-background-clip",
  background: "background",
  backgroundColor: "background-color",
  backgroundImage: "background-image",
  boxShadow: "box-shadow",
  textShadow: "text-shadow",
  filter: "filter",
  webkitFilter: "-webkit-filter",
  color: "color",
  outline: "outline",
  outlineColor: "outline-color",
  border: "border",
  borderTop: "border-top",
  borderRight: "border-right",
  borderBottom: "border-bottom",
  borderLeft: "border-left",
  borderBlock: "border-block",
  borderBlockStart: "border-block-start",
  borderBlockEnd: "border-block-end",
  borderInline: "border-inline",
  borderInlineStart: "border-inline-start",
  borderInlineEnd: "border-inline-end",
  borderColor: "border-color",
};

function unwrapChain(node) {
  return node?.type === "ChainExpression" ? node.expression : node;
}

function isStyleMember(node) {
  const inner = unwrapChain(node);
  return inner?.type === "MemberExpression" && getPropertyKey(inner.property, inner.computed) === "style";
}

function makeInlineLintConfig(config) {
  return {
    ...config,
    ignoreFiles: new Set(),
    fontFamilyAllowFiles: new Set(),
    backdropAllowFiles: new Set(),
    gradientTextAllowFiles: new Set(),
    scopedRootRules: {},
    importantAllowFiles: new Set(),
    importantCaps: {},
    edgeHighlightCaps: {},
    uppercaseCaps: {},
    gradientCaps: {},
    chromaticColorCaps: {},
    tokenFiles: new Set(),
  };
}

function runInlineCssLint(rel, line, syntheticCss, config) {
  const key = `js-inline/${rel}`;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return checkCssDesignRules(
    { [key]: syntheticCss },
    makeInlineLintConfig(config),
    { filePrefix: "src/" },
  ).map((msg) => msg.replace(new RegExp(`src/${escaped}:\\d+`), `src/${rel}:${line}`));
}

/**
 * Catch inline style bypasses in JS (`el.style.*`, `setProperty`, `cssText`, `setAttribute("style", ...)`,
 * `Object.assign(el.style, { ... })`, `el.setCssStyles({ ... })`, `el.setCssProps({ ... })`).
 */
export function checkJsInlineDesignSlop(jsFilesByRel, config = AGENT_DECK_DESIGN_CONFIG) {
  const errors = [];
  for (const rel of Object.keys(jsFilesByRel).sort()) {
    const code = jsFilesByRel[rel];
    if (!code || (!code.includes("style") && !code.includes("setAttribute") && !code.includes("setCssStyles") && !code.includes("setCssProps"))) {
      continue;
    }
    const ast = espree.parse(code, { ecmaVersion: "latest", sourceType: "module", loc: true });
    walkAst(ast, (node) => {
      if (node.type === "AssignmentExpression" && node.left?.type === "MemberExpression" && isStyleMember(node.left.object)) {
        const jsProp = getPropertyKey(node.left.property, node.left.computed);
        const val = getStaticStringValue(node.right);
        if (val == null) return;
        const line = node.loc?.start?.line || 1;
        if (jsProp === "cssText") {
          errors.push(...runInlineCssLint(rel, line, `:scope { ${val} }`, config));
        } else if (jsProp && JS_STYLE_PROP_TO_CSS[jsProp]) {
          errors.push(...runInlineCssLint(rel, line, `:scope {\n${JS_STYLE_PROP_TO_CSS[jsProp]}: ${val};\n}`, config));
        }
      } else if (node.type === "CallExpression" && node.callee?.type === "MemberExpression") {
        const method = getPropertyKey(node.callee.property, node.callee.computed);
        const line = node.loc?.start?.line || 1;
        if (method === "setProperty" && isStyleMember(node.callee.object)) {
          const cssProp = getStaticStringValue(node.arguments?.[0])?.trim().toLowerCase();
          const cssVal = getStaticStringValue(node.arguments?.[1]);
          const priority = getStaticStringValue(node.arguments?.[2])?.trim().toLowerCase();
          if (cssProp && cssVal != null) {
            const fullVal = priority === "important" ? `${cssVal} !important` : cssVal;
            errors.push(...runInlineCssLint(rel, line, `:scope {\n${cssProp}: ${fullVal};\n}`, config));
          }
        } else if (method === "setAttribute") {
          const attr = getStaticStringValue(node.arguments?.[0])?.trim().toLowerCase();
          const cssText = getStaticStringValue(node.arguments?.[1]);
          if (attr === "style" && cssText != null) errors.push(...runInlineCssLint(rel, line, `:scope { ${cssText} }`, config));
        } else {
          const isAssignStyle = method === "assign"
            && node.callee.object?.type === "Identifier"
            && node.callee.object.name === "Object"
            && isStyleMember(node.arguments?.[0]);
          const isCssBag = method === "setCssStyles" || method === "setCssProps";
          const objArg = isAssignStyle ? node.arguments?.[1] : (isCssBag ? node.arguments?.[0] : null);
          if (objArg?.type === "ObjectExpression") {
            for (const propNode of objArg.properties || []) {
              if (propNode.type !== "Property") continue;
              const rawKey = getPropertyKey(propNode.key, propNode.computed);
              const val = getStaticStringValue(propNode.value);
              if (!rawKey || val == null) continue;
              const cssProp = JS_STYLE_PROP_TO_CSS[rawKey] || (rawKey.includes("-") ? rawKey.toLowerCase() : null);
              if (!cssProp) continue;
              const pLine = propNode.loc?.start?.line || line;
              errors.push(...runInlineCssLint(rel, pLine, `:scope {\n${cssProp}: ${val};\n}`, config));
            }
          }
        }
      }
    });
  }
  return errors;
}

export function runDesignLint(root = DEFAULT_ROOT, config = AGENT_DECK_DESIGN_CONFIG) {
  const stylesDir = path.join(root, config.cssDir);
  const cssFiles = walkFiles(stylesDir, ".css");
  const cssErrors = checkCssDesignRules(cssFiles, config, { filePrefix: `${config.cssDir}/` });

  const jsDir = path.join(root, config.jsDir || "src");
  const jsFiles = walkFiles(jsDir, ".js");
  const jsErrors = checkJsInlineDesignSlop(jsFiles, config);

  const errors = [...cssErrors, ...jsErrors];
  return {
    ok: errors.length === 0,
    cssCount: Object.keys(cssFiles).length,
    jsCount: Object.keys(jsFiles).length,
    errors,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const rootFlagIdx = process.argv.indexOf("--root");
  const cliRoot = rootFlagIdx !== -1 && process.argv[rootFlagIdx + 1]
    ? path.resolve(process.argv[rootFlagIdx + 1])
    : DEFAULT_ROOT;
  const res = runDesignLint(cliRoot);
  if (!res.ok) {
    console.error(`✗ design lint failed (${res.errors.length} issue(s)):\n- ${res.errors.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`PASS lint-design: ${res.cssCount} CSS + ${res.jsCount} JS files · anti-AI-slop rules clean`);
}
