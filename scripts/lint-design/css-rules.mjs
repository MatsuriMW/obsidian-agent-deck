import {
  AGENT_DECK_DESIGN_CONFIG,
  BORDER_PROP_RE,
  CSS_INHERIT_KEYWORD_RE,
  FONT_SHORTHAND_KEYWORD_RE,
  GLOBAL_ROOT_RE,
  GRADIENT_RE,
  SYSTEM_EMOJI_FONT_RE,
} from "./config.mjs";
import {
  extractCssDeclarations,
  extractDropShadowArgs,
  parseSuppressions,
  scanTopLevelCssHeaders,
  splitTopLevelComma,
  stripBalancedColorFns,
  stripVarFallbacks,
} from "./css-parser.mjs";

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

const FIELD_SHELL_INNER_SELECTOR_RE = /\.(?:ad-search__input|ad-field-shell__control|ad-select-shell__input|ad-ptb-search__input)(?![a-zA-Z0-9_-])/;

function isZeroOrNoneReset(prop, value) {
  const clean = String(value || "").replace(/\s*!important\s*$/i, "").trim().toLowerCase();
  if (prop === "outline" || prop === "border") return clean === "none" || clean === "0" || clean === "0px";
  return false;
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
    for (const { prop, value, line, inPrintMedia, inReducedMotion, duplicateInBlock, selectorChain } of decls) {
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

      // 11. no-duplicate-field-shell-reset
      if (
        rel.startsWith("views/")
        && isZeroOrNoneReset(prop, value)
        && Array.isArray(selectorChain)
        && selectorChain.some((sel) => FIELD_SHELL_INNER_SELECTOR_RE.test(sel))
        && !isSuppressed(line, "no-duplicate-field-shell-reset")
      ) {
        errors.push(`${loc} [no-duplicate-field-shell-reset] Redundant "${prop}: ${value}" on compound field-shell inner control; base/forms.css already owns this reset.`);
      }
    }
  }

  return errors;
}
