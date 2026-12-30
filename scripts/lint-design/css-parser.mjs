import { AT_GROUP_RE, SUPPRESS_RE } from "./config.mjs";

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
      selectorChain: blockStack.filter((b) => !b.isAtRule).map((b) => b.header),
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
          header,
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

export function splitTopLevelComma(str) {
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

export function extractDropShadowArgs(value) {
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

export function stripBalancedColorFns(str) {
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

/**
 * Scan top-level rule blocks (including rules inside @media/@container/@supports)
 * and invoke `onHeader(header, startLine)` for each rule header.
 */
export function scanTopLevelCssHeaders(source, onHeader) {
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
