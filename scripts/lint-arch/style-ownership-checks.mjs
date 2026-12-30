import { transformSync } from "esbuild";

import { stripCssCommentsPreserveLines } from "../lint-design.mjs";

import { getJsStaticStringValue, parseModuleAst, walkAst } from "./ast-primitives.mjs";

export const CSS_SHARED_BASE_FILES = new Set([
  "base/buttons.css",
  "base/forms.css",
  "base/pills.css",
  "base/surfaces.css",
  "base/icons.css",
  "base/controls.css",
  "base/inline-note.css",
  "base/attention-ruler.css",
  "base/modals-shell.css",
]);

export const CSS_HOST_ROOT_CLASSES = new Set(["ad-view", "ad-modal", "ad-settings"]);
export const CSS_DOCUMENT_STATE_CLASSES = new Set(["ad-dragging-item", "ad-dragging-session"]);

export const CSS_VIEW_SURFACES = {
  "attention-ruler": {
    cssFiles: [],
    jsOwners: ["ui/attention-ruler/"],
  },
  sidebar: {
    cssFiles: ["views/sidebar.css", "views/sidebar-cards.css"],
    jsOwners: ["ui/sidebar/"],
  },
  "project-board": {
    cssFiles: ["views/project-task-board.css", "views/project-board-cards.css", "views/project-board-focus.css"],
    jsOwners: ["ui/project-board/"],
  },
  editor: {
    cssFiles: ["views/editor.css"],
    jsOwners: ["ui/editor/"],
  },
  keyword: {
    cssFiles: ["views/keyword.css"],
    jsOwners: ["ui/keyword/"],
  },
  "record-views": {
    cssFiles: ["views/record-views.css"],
    jsOwners: ["ui/record-views/"],
  },
  "fractal-board": {
    cssFiles: ["views/fractal-board.css"],
    jsOwners: ["ui/fractal-board/"],
  },
  settings: {
    cssFiles: ["views/settings.css", "views/settings-agents.css", "views/settings-tabs.css"],
    jsOwners: ["ui/settings/"],
  },
  modals: {
    cssFiles: ["views/modals.css"],
    jsOwners: ["ui/modals/", "plugin/ui-lifecycle.js"],
  },
  conversation: {
    cssFiles: ["views/conversation.css"],
    jsOwners: ["ui/conversation/"],
  },
  workbench: {
    cssFiles: ["views/workbench.css"],
    jsOwners: ["ui/workbench/"],
  },
  "reply-inbox": {
    cssFiles: ["views/reply-inbox.css"],
    jsOwners: ["ui/reply-inbox/"],
  },
  review: {
    cssFiles: ["views/review.css"],
    jsOwners: ["ui/review/"],
  },
  memory: {
    cssFiles: ["views/memory-board.css", "views/memory-graph.css"],
    jsOwners: ["ui/memory/"],
  },
};

export function checkStyleEntry(source, cssFilesByRel = null) {
  const file = "src/styles/index.css";
  const { code, warnings } = transformSync(source, { loader: "css", legalComments: "none", sourcefile: file });
  // esbuild prints each parsed import on its own line and removes comments.
  const lines = code.trimEnd().split("\n").filter(Boolean);
  if (warnings.length || !lines.every((line) => line.startsWith("@import "))) {
    return [`Style entry guard: ${file} only accepts @import rules and comments. Move feature rules to their stylesheet in src/styles/.`];
  }
  const layerRank = (p) => (/^\.\/base\/motion\.css$/.test(p) ? 2 : /^\.\/views\//.test(p) ? 1 : /^\.\/base\//.test(p) ? 0 : -1);
  let maxRank = -1;
  const errors = [];
  const importedRels = new Set();
  for (const line of lines) {
    const m = /^@import\s+(?:url\()?\s*["']([^"']+)["']/.exec(line);
    const importPath = m?.[1] || "";
    const rank = layerRank(importPath);
    if (rank >= 0) {
      if (rank < maxRank) {
        return [`Style entry order guard: ${file} must import layers in order base/* -> views/* -> base/motion.css (out-of-order: ${importPath}).`];
      }
      maxRank = rank;
    }
    const rel = importPath.replace(/^\.\//, "");
    if (cssFilesByRel && /^(?:base|views)\//.test(rel)) {
      importedRels.add(rel);
      if (!Object.hasOwn(cssFilesByRel, rel)) {
        errors.push(`Style entry ghost import: ${file} imports ./${rel} which does not exist.`);
      }
    }
  }
  if (cssFilesByRel) {
    const rawSeen = new Set();
    for (const m of stripCssCommentsPreserveLines(source).matchAll(/@import\s+(?:url\()?\s*["']([^"']+)["']/g)) {
      const rel = (m[1] || "").replace(/^\.\//, "");
      if (!/^(?:base|views)\//.test(rel)) continue;
      if (rawSeen.has(rel)) {
        errors.push(`Style entry duplicate import: ${file} imports ./${rel} multiple times.`);
      }
      rawSeen.add(rel);
    }
    for (const rel of Object.keys(cssFilesByRel).sort()) {
      if (/^(?:base|views)\//.test(rel) && !importedRels.has(rel)) {
        errors.push(`Style entry orphan stylesheet: src/styles/${rel} is missing from ${file}.`);
      }
    }
  }
  return errors;
}

/**
 * Extract `.ad-*` class names from CSS selector headers (supporting CSS nesting
 * `& .ad-child`, `@scope (...)`, and `@media`/`@container` wrappers while ignoring
 * comments, string literals, and `@keyframes`/`@font-face`/`@property`/`@page` blocks).
 */
export function extractCssSelectorClasses(cssText, { ignoreTopLevelTokenScopes = false } = {}) {
  const noComments = stripCssCommentsPreserveLines(cssText);
  const classes = new Set();
  const stack = [];
  let buf = "";
  let inStr = null;
  const markDecl = (stmt) => {
    const trim = stmt.trim();
    if (!trim) return;
    const top = stack[stack.length - 1];
    if (!top || top.kind !== "rule") return;
    const colon = trim.indexOf(":");
    if (colon > 0 && !trim.slice(0, colon).trim().startsWith("--")) {
      top.hasRealDecl = true;
    }
  };
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i];
    if (inStr) {
      if (ch === "\\" && i + 1 < noComments.length) {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === "{") {
      const trim = buf.trim();
      const inSkip = stack.some((f) => f.kind === "skip");
      if (inSkip || /^@(?:keyframes|font-face|property|page)\b/i.test(trim)) {
        stack.push({ kind: "skip", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule: false });
      } else if (/^@(?:media|supports|layer|container|scope|starting-style)\b/i.test(trim)) {
        if (/^@scope\b/i.test(trim)) {
          for (const m of trim.matchAll(/\.(ad-[a-z0-9_-]+)/g)) classes.add(m[1]);
        }
        stack.push({ kind: "at", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule: false });
      } else {
        const isTopLevelRule = !stack.some((f) => f.kind === "rule");
        for (let k = stack.length - 1; k >= 0; k -= 1) {
          if (stack[k].kind === "rule") {
            stack[k].hasChildRule = true;
            break;
          }
        }
        stack.push({ kind: "rule", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule });
      }
      buf = "";
    } else if (ch === "}") {
      markDecl(buf);
      const popped = stack.pop();
      if (popped && popped.kind === "rule" && (!ignoreTopLevelTokenScopes || !popped.isTopLevelRule || popped.hasRealDecl || popped.hasChildRule)) {
        for (const m of popped.header.matchAll(/\.(ad-[a-z0-9_-]+)/g)) classes.add(m[1]);
      }
      buf = "";
    } else if (ch === ";") {
      markDecl(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  return classes;
}

const KNOWN_NON_SHARED_BASE_FILES = new Set(["base/tokens.css", "base/motion.css"]);

export function checkCssViewOwnership(
  cssFilesByRel,
  jsFilesByRel,
  {
    surfaces = CSS_VIEW_SURFACES,
    sharedBaseFiles = CSS_SHARED_BASE_FILES,
    hostRootClasses = CSS_HOST_ROOT_CLASSES,
    documentStateClasses = CSS_DOCUMENT_STATE_CLASSES,
    enforceRegistryExistence = false,
  } = {},
) {
  const errors = [];
  const sharedClasses = new Set([...(hostRootClasses || []), ...(documentStateClasses || [])]);
  for (const rel of [...(sharedBaseFiles || [])].sort()) {
    if (enforceRegistryExistence && !Object.hasOwn(cssFilesByRel || {}, rel)) {
      errors.push(`CSS base ownership error: CSS_SHARED_BASE_FILES lists missing src/styles/${rel}`);
    }
  }
  for (const rel of Object.keys(cssFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (norm.startsWith("base/") && !sharedBaseFiles.has(norm) && !KNOWN_NON_SHARED_BASE_FILES.has(norm)) {
      errors.push(`CSS base ownership error: src/styles/${norm} is not registered in CSS_SHARED_BASE_FILES`);
    }
    if (!sharedBaseFiles.has(rel)) continue;
    for (const cls of extractCssSelectorClasses(cssFilesByRel[rel], { ignoreTopLevelTokenScopes: true })) {
      sharedClasses.add(cls);
    }
  }

  const cssToSurface = new Map();
  for (const [surfaceName, cfg] of Object.entries(surfaces || {})) {
    for (const cssRel of cfg?.cssFiles || []) {
      if (enforceRegistryExistence && !Object.hasOwn(cssFilesByRel || {}, cssRel)) {
        errors.push(`CSS view ownership error: CSS_VIEW_SURFACES["${surfaceName}"] lists missing src/styles/${cssRel}`);
      }
      if (cssToSurface.has(cssRel)) {
        errors.push(`CSS view ownership error: src/styles/${cssRel} is registered in multiple surfaces (${cssToSurface.get(cssRel)}, ${surfaceName})`);
      } else {
        cssToSurface.set(cssRel, surfaceName);
      }
    }
  }

  const classToSurfaces = new Map();
  for (const rel of Object.keys(cssFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.startsWith("views/")) continue;
    const surfaceName = cssToSurface.get(norm);
    if (!surfaceName) {
      errors.push(`CSS view ownership error: src/styles/${norm} is not registered in CSS_VIEW_SURFACES`);
      continue;
    }
    for (const cls of extractCssSelectorClasses(cssFilesByRel[rel])) {
      if (sharedClasses.has(cls)) continue;
      if (!classToSurfaces.has(cls)) classToSurfaces.set(cls, new Set());
      classToSurfaces.get(cls).add(surfaceName);
    }
  }

  for (const [cls, surfaceSet] of [...classToSurfaces.entries()].sort()) {
    if (surfaceSet.size > 1) {
      errors.push(
        `Cross-surface CSS class ownership conflict: .${cls} is defined in multiple surfaces (${[...surfaceSet].sort().join(", ")})`,
      );
    }
  }

  for (const rel of Object.keys(jsFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (norm.startsWith("locales/")) continue;
    let ast;
    try {
      ast = parseModuleAst(jsFilesByRel[rel]);
    } catch {
      continue;
    }
    const refs = new Set();
    walkAst(ast, (node) => {
      let text = "";
      if (node.type === "Literal" && typeof node.value === "string") text = node.value;
      else if (node.type === "TemplateElement") text = node.value?.cooked ?? node.value?.raw ?? "";
      else if (node.type === "BinaryExpression" || node.type === "TemplateLiteral") text = getJsStaticStringValue(node) || "";
      if (!text) return;
      for (const m of text.matchAll(/(?<![-A-Za-z0-9_])(ad-[a-z0-9_-]+)/g)) refs.add(m[1]);
    });
    for (const cls of [...refs].sort()) {
      const owners = classToSurfaces.get(cls);
      if (!owners) continue;
      const allowed = [...owners].some((surfaceName) => {
        const jsOwners = surfaces[surfaceName]?.jsOwners || [];
        return jsOwners.some((owner) => (owner.endsWith("/") ? norm.startsWith(owner) : norm === owner));
      });
      if (!allowed) {
        errors.push(
          `Cross-surface CSS leak: src/${norm} references view-private class .${cls} owned by ${[...owners].sort().join(", ")}`,
        );
      }
    }
  }

  return errors;
}
