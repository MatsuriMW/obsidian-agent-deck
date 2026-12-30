import * as espree from "espree";

import { getJsStaticStringValue, parseModuleAst, propertyName, walkAst } from "./ast-primitives.mjs";

import { parseStaticImports, resolveRelImport } from "./path-and-import-graph.mjs";

export function checkDirectiveComments(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    let ast;
    try {
      ast = espree.parse(String(code || ""), {
        ecmaVersion: "latest",
        sourceType: "module",
        comment: true,
        loc: true,
      });
    } catch {
      continue;
    }
    for (const c of ast.comments || []) {
      const text = String(c.value || "").trim();
      const line = c.loc?.start?.line ?? 1;
      if (/^eslint-disable(?:-next-line|-line)?(?=$|\s)/i.test(text)) {
        if (!/\s--\s*\S/.test(text)) {
          errors.push(`Undescribed eslint directive in src/${rel}:${line}: append " -- <reason>" explaining why the suppression is necessary`);
        }
        continue;
      }
      if (/^@ts-ignore(?=$|\s|:)/i.test(text)) {
        errors.push(`Forbidden @ts-ignore in src/${rel}:${line}: fix the type or use "@ts-expect-error -- <reason>"`);
        continue;
      }
      if (/^@ts-expect-error(?=$|\s|:)/i.test(text) && !/\s--\s*\S/.test(text)) {
        errors.push(`Undescribed @ts-expect-error in src/${rel}:${line}: append " -- <reason>" explaining why the suppression is necessary`);
      }
    }
  }
  return errors;
}

const UI_GRAMMAR_CONSUMER_RE = /^(?:main|notes\/sessions|tracking\/external-state|menubar\/[^/]+|ui\/(?:sidebar|review|editor|project-board|fractal-board)\/[^/]+)\.js$/;
const RAW_GRAMMAR_MARKER_RE = /ad-cont:|ad-child(?:-group|-detail)?:|ad-journal-project|agent-deck:(?:layout|section):|<!--\s*\/?agent-deck-project\b/;

// Titles may contain the brand name. Only flag path literals or direct root joins.
export function checkDataPathBoundary(filesByRel) {
  const errors = [];
  const value = n => n?.type === "TemplateElement" ? n.value.cooked ?? n.value.raw
    : n?.type === "Literal" ? n.regex?.pattern ?? n.value : "";
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (rel === "data-paths.js" || !/agent deck|dataDir|\broot\b|\\[ux]/i.test(code)) continue;
    const roots = new Set(), pathObjects = new Set(), settingsObjects = new Set();
    const isPaths = n => n?.callee?.name === "resolveDataPaths" || /^(?:paths|dataPaths|DEFAULT_PATHS)$/.test(n?.name) || pathObjects.has(n?.name);
    const isSettings = n => /^(?:s|cfg|settings)$/.test(n?.name || n?.property?.name) || settingsObjects.has(n?.name);
    const isRoot = n => /^agent deck$/i.test(value(n))
      || (n?.type === "MemberExpression" && (n.property.name === "dataDir" || n.property.value === "dataDir"
        || (n.property.name === "root" && (isPaths(n.object) || /paths|data/i.test(n.object.name || "")))))
      || (n?.type === "Identifier" && roots.has(n.name));
    let hit;
    walkAst(parseModuleAst(code), node => {
      if (node.type === "VariableDeclarator") {
        const { id, init } = node;
        if (id.type === "Identifier") {
          if (isRoot(init)) roots.add(id.name);
          if (isPaths(init)) pathObjects.add(id.name);
          if (isSettings(init)) settingsObjects.add(id.name);
        } else if (id.type === "ObjectPattern") {
          for (const property of id.properties) {
            const field = property.key?.name || property.key?.value;
            const binding = property.value?.left || property.value;
            if (binding?.type === "Identifier" && ((field === "dataDir" && isSettings(init))
              || (field === "root" && isPaths(init)))) roots.add(binding.name);
          }
        }
      }
      if (hit) return;
      if (/agent deck[\\/]/i.test(value(node))
        || (node.type === "BinaryExpression" && node.operator === "+" && isRoot(node.left) && /^[\\/]/.test(value(node.right)))
        || (node.type === "TemplateLiteral" && node.expressions.some((e, i) =>
          isRoot(e) && /^[\\/]/.test(value(node.quasis[i + 1]))))
        || (node.type === "CallExpression" && ["join", "resolve"].includes(node.callee.name || node.callee.property?.name)
          && node.arguments.slice(0, -1).some(isRoot))) hit = node;
    });
    if (hit) errors.push("Data path boundary: src/" + rel + ":" + code.slice(0, hit.start).split("\n").length
      + " must use resolveDataPaths in src/data-paths.js");
  }
  return errors;
}

export function checkGrammarMarkerBoundary(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    if (!UI_GRAMMAR_CONSUMER_RE.test(norm)) continue;
    const ast = parseModuleAst(code);
    let hit = "";
    walkAst(ast, (node) => {
      if (hit) return;
      if (node.type === "Literal") {
        const text = typeof node.value === "string"
          ? node.value
          : (node.regex ? node.regex.pattern : "");
        if (text && RAW_GRAMMAR_MARKER_RE.test(text)) hit = text;
      } else if (node.type === "TemplateElement") {
        const text = node.value?.cooked ?? node.value?.raw ?? "";
        if (text && RAW_GRAMMAR_MARKER_RE.test(text)) hit = text;
      }
    });
    if (hit) {
      errors.push(
        `Grammar boundary violation: src/${norm} matches raw internal marker (${JSON.stringify(hit.slice(0, 48))}); use helpers in src/core/outline.js or src/journal/child-executions.js`,
      );
    }
  }
  return errors;
}

const ALLOW_AUTO_TITLE_INDEX_FILES = new Set([
  "core/session-title-core.js",
  "tracking/session-titles.js",
  "journal/session-state.js",
]);
const SESSION_TITLE_CONSUMER_FILES = new Set([
  "ui/sidebar/view-cards.js",
  "ui/sidebar/view.js",
  "menubar/state.js",
  "projects/task-model.js",
  "projects/attention-model.js",
  "ui/review/review-data.js",
  "notes/sessions.js",
  "plugin/client-bridge.js",
  "delegation/conversation.js",
  "tracking/external-state.js",
  "notes/delegation.js",
  "notes/recent-questions.js",
  "journal/spiral-compat.js",
]);
const DUPLICATE_TITLE_SYMBOLS = new Set([
  "isPlaceholderClientTitle",
  "isNoisePathBase",
  "PLACEHOLDER_CLIENT_TITLES",
  "NOISE_PATH_BASE_RE",
]);

export function checkSessionTitleBoundary(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    const ast = parseModuleAst(code);
    const deps = new Set(parseStaticImports(code).map((spec) => resolveRelImport(norm, spec)));

    if (SESSION_TITLE_CONSUMER_FILES.has(norm) && !deps.has("core/session-title-core.js")) {
      errors.push(
        `Session title boundary violation: src/${norm} must import resolveSessionDisplayTitle from src/core/session-title-core.js`,
      );
    }

    let autoTitleIndexHit = false;
    const dupHits = new Set();
    walkAst(ast, (node) => {
      if (!ALLOW_AUTO_TITLE_INDEX_FILES.has(norm) && !autoTitleIndexHit && node.type === "MemberExpression" && node.computed) {
        const inner = node.object?.type === "ChainExpression" ? node.object.expression : node.object;
        const propName = inner?.type === "MemberExpression"
          ? (inner.computed ? inner.property?.value : inner.property?.name)
          : "";
        if (propName === "menuBarAutoTitles") autoTitleIndexHit = true;
      }
      if (norm !== "core/session-title-core.js") {
        if (node.type === "FunctionDeclaration" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        } else if (node.type === "VariableDeclarator" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        }
      }
    });
    if (autoTitleIndexHit) {
      errors.push(
        `Session title boundary violation: src/${norm} indexes menuBarAutoTitles[...] directly; route via src/core/session-title-core.js or src/tracking/session-titles.js`,
      );
    }
    for (const sym of [...dupHits].sort()) {
      errors.push(
        `Session title boundary violation: src/${norm} duplicates ${sym}; import/re-export from src/core/session-title-core.js`,
      );
    }
  }
  return errors;
}

export function checkSubprocessWindowsHide(filesByRel) {
  const errors = [];
  const childProcessModule = (name) => name === "node:child_process" || name === "child_process";
  const method = /^(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)$/;
  const posixBinary = /^(?:\/usr\/s?bin\/|\/bin\/|xdg-open$|ps$)/;
  const hidesOnWindows = (node) => node?.value === true || (
    node?.type === "BinaryExpression" && node.operator === "===" && node.right?.value === "win32" &&
    (node.left?.name === "platform" || (node.left?.object?.name === "process" && node.left?.property?.name === "platform"))
  );
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (!/\bchild_process\b/.test(code)) continue;
    const ast = parseModuleAst(code);
    const calls = new Map();
    const namespaces = new Set();
    walkAst(ast, (node) => {
      if (node.type === "ImportDeclaration" && childProcessModule(node.source?.value)) {
        for (const spec of node.specifiers) {
          if (spec.type === "ImportSpecifier") {
            const name = spec.imported.name || spec.imported.value;
            if (method.test(name)) calls.set(spec.local.name, name);
          } else namespaces.add(spec.local.name);
        }
      }
      if (node.type === "VariableDeclarator" && node.init?.type === "CallExpression" &&
          node.init.callee?.name === "require" && childProcessModule(node.init.arguments?.[0]?.value)) {
        if (node.id.type === "Identifier") namespaces.add(node.id.name);
        if (node.id.type === "ObjectPattern") {
          for (const prop of node.id.properties) {
            const name = propertyName(prop.key, prop.computed);
            if (method.test(name) && prop.value?.type === "Identifier") calls.set(prop.value.name, name);
          }
        }
      }
    });
    if (!calls.size && !namespaces.size) continue;
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const { callee, arguments: args } = node;
      const fnName = callee.type === "Identifier" ? calls.get(callee.name)
        : callee.type === "MemberExpression" && namespaces.has(callee.object?.name) ? propertyName(callee.property, callee.computed) : "";
      if (!fnName || !method.test(fnName)) return;
      if (typeof args[0]?.value === "string" && posixBinary.test(args[0].value)) return;
      if (rel === "security.js" && fnName === "spawn") return; // wrapped with win32 windowsHide branches
      const opts = args[1]?.type === "ObjectExpression" ? args[1] : args[2];
      const hide = opts?.type === "ObjectExpression" && opts.properties.findLast(
        (prop) => prop.type === "SpreadElement" || propertyName(prop.key, prop.computed) === "windowsHide",
      );
      if (!hidesOnWindows(hide?.value)) {
        errors.push(`Windows subprocess guard: src/${rel} calls ${fnName}() without windowsHide: true on Windows`);
      }
    });
  }
  return errors;
}

const BARE_PATH_PROPS = new Set(["join", "resolve", "normalize", "dirname", "basename", "extname", "relative", "isAbsolute", "sep", "delimiter"]);
const STRICT_PLATFORM_PATH_PROPS = new Set(["basename", "isAbsolute", "extname", "sep", "delimiter"]);

function hasPlatformParam(params) {
  let found = false;
  const check = (p) => {
    if (!p || found) return;
    if (p.type === "Identifier" && p.name === "platform") found = true;
    else if (p.type === "AssignmentPattern") check(p.left);
    else if (p.type === "ObjectPattern") {
      for (const prop of p.properties || []) {
        if (prop.type === "Property") {
          if (prop.key?.name === "platform" || prop.key?.value === "platform") found = true;
          check(prop.value);
        }
      }
    }
  };
  for (const p of params || []) check(p);
  return found;
}

export function checkPlatformPathPrimitives(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    if (!code || !code.includes("platform") || !/\bpath(?:\.|\[)/.test(code)) continue;
    const norm = rel.replace(/\\/g, "/");
    const ast = parseModuleAst(code);
    const inspectBody = (fnNode) => {
      let hasExplicit = false;
      const bare = [];
      const walk = (n) => {
        if (!n || typeof n !== "object") return;
        if (
          n !== fnNode
          && (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression")
          && hasPlatformParam(n.params)
        ) {
          return;
        }
        if (n.type === "MemberExpression" && n.object?.type === "Identifier" && n.object.name === "path") {
          const prop = !n.computed
            ? n.property?.name
            : (n.property?.type === "Literal" && typeof n.property.value === "string" ? n.property.value : "");
          if (prop === "win32" || prop === "posix") hasExplicit = true;
          else if (BARE_PATH_PROPS.has(prop)) bare.push({ prop, line: n.loc?.start?.line || 0 });
        }
        for (const [k, v] of Object.entries(n)) {
          if (k === "loc" || k === "range" || k === "start" || k === "end") continue;
          if (Array.isArray(v)) {
            for (const item of v) walk(item);
          } else if (v && typeof v === "object" && typeof v.type === "string") {
            walk(v);
          }
        }
      };
      walk(fnNode.body);
      const strictBare = bare.filter((b) => STRICT_PLATFORM_PATH_PROPS.has(b.prop));
      if ((hasExplicit && bare.length > 0) || strictBare.length > 0) {
        const name = fnNode.id?.name || "anonymous";
        const flagged = hasExplicit ? bare : strictBare;
        const detail = flagged.map((b) => `path.${b.prop}@L${b.line}`).join(", ");
        const reason = hasExplicit
          ? "mixes explicit path.win32/path.posix with bare host"
          : "uses host-dependent";
        errors.push(`Cross-platform path guard: src/${norm} function ${name}() ${reason} ${detail}; use explicit path.win32.* / path.posix.*`);
      }
    };
    walkAst(ast, (node) => {
      if (
        (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression")
        && hasPlatformParam(node.params)
      ) {
        inspectBody(node);
      }
    });
  }
  return errors;
}

const AUTHOR_CREDIT_ALLOWED_FILES = new Set([
  "ui/settings/about.js",
]);

export function checkOpenSourceHygiene(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (/\/Users\/chenchen/.test(code) || /Documents[/\\]马自立/.test(code) || /vault=马自立/.test(code)) {
      errors.push(`Open-source hygiene violation: src/${rel} contains personal local path or vault name`);
      continue;
    }
    const allowAuthorName = AUTHOR_CREDIT_ALLOWED_FILES.has(rel) || rel.startsWith("locales/");
    if (!allowAuthorName && /马自立/.test(code)) {
      errors.push(`Open-source hygiene violation: src/${rel} contains personal local path or vault name`);
    }
  }
  return errors;
}

export function hasRegexLookbehind(pattern) {
  const s = String(pattern || "");
  let inClass = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(" && s[i + 1] === "?" && s[i + 2] === "<" && (s[i + 3] === "=" || s[i + 3] === "!")) {
      return true;
    }
  }
  return false;
}

export function checkNoRegexLookbehind(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    if (!code || (!code.includes("?<") && !code.includes("RegExp"))) continue;
    const norm = rel.replace(/\\/g, "/");
    let ast;
    try {
      ast = espree.parse(String(code), { ecmaVersion: "latest", sourceType: "module", loc: true });
    } catch {
      continue;
    }
    walkAst(ast, (node) => {
      const line = node.loc?.start?.line || 0;
      if (node.type === "Literal" && node.regex && hasRegexLookbehind(node.regex.pattern)) {
        errors.push(`Regex compatibility violation: src/${norm}:${line} uses lookbehind unsupported on iOS < 16.4`);
        return;
      }
      if (node.type === "NewExpression" || node.type === "CallExpression") {
        const isRegExp = (node.callee?.type === "Identifier" && node.callee.name === "RegExp")
          || (node.callee?.type === "MemberExpression" && !node.callee.computed && node.callee.property?.name === "RegExp");
        if (!isRegExp) return;
        const arg0 = node.arguments?.[0];
        const staticVal = getJsStaticStringValue(arg0);
        if (staticVal != null) {
          if (hasRegexLookbehind(staticVal)) {
            errors.push(`Regex compatibility violation: src/${norm}:${line} constructs RegExp with lookbehind unsupported on iOS < 16.4`);
          }
          return;
        }
        if (arg0?.type === "TemplateLiteral") {
          for (const q of arg0.quasis || []) {
            const chunk = q.value?.cooked ?? q.value?.raw ?? "";
            if (hasRegexLookbehind(chunk)) {
              errors.push(`Regex compatibility violation: src/${norm}:${line} constructs RegExp template with lookbehind unsupported on iOS < 16.4`);
              break;
            }
          }
        }
      }
    });
  }
  return errors;
}

export function checkMemoryIdSingleSource(filesByRel = {}) {
  const errors = [];
  const memoryIdLitRe = /^\^m-\[/;
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.endsWith(".js") || norm === "memory/graph.js") continue;
    const ast = parseModuleAst(String(code || ""));
    walkAst(ast, (node) => {
      if (node.type === "Literal" && node.regex && memoryIdLitRe.test(node.regex.pattern || "")) {
        const line = node.loc?.start?.line || 0;
        errors.push(`Memory ID single-source violation: src/${norm}@L${line} hardcodes /${node.regex.pattern}/${node.regex.flags}; import MEMORY_ID_RE from src/memory/graph.js or src/context-core/memory-ops.js`);
      } else if (
        node.type === "NewExpression"
        && node.callee?.type === "Identifier"
        && node.callee.name === "RegExp"
        && node.arguments?.[0]?.type === "Literal"
        && typeof node.arguments[0].value === "string"
        && memoryIdLitRe.test(node.arguments[0].value)
      ) {
        const line = node.loc?.start?.line || 0;
        errors.push(`Memory ID single-source violation: src/${norm}@L${line} hardcodes new RegExp("${node.arguments[0].value}"); import MEMORY_ID_RE from src/memory/graph.js or src/context-core/memory-ops.js`);
      }
    });
  }
  return errors;
}

const TOKEN_FIELD_RE = /(?:^|_)out(?:$|_)|outTok|outTokens|inTok|token|fresh|cached|input|output|cache|thoughts|prompt|completion/i;

function exprMentionsTokenField(node) {
  let hit = false;
  walkAst(node, (n) => {
    if (hit) return;
    if (n.type === "Identifier" && TOKEN_FIELD_RE.test(n.name)) hit = true;
    else if (n.type === "MemberExpression") {
      const name = propertyName(n.property, n.computed);
      if (name && TOKEN_FIELD_RE.test(name)) hit = true;
    }
  });
  return hit;
}

export function checkSafeTokenCoercion(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.startsWith("adapters/") || norm === "adapters/transcript-usage-core.js") continue;
    if (!/\bNumber\s*\(/.test(code) || !/\|\|\s*0\b/.test(code)) continue;
    const ast = parseModuleAst(code);
    walkAst(ast, (node) => {
      if (
        node.type === "LogicalExpression"
        && node.operator === "||"
        && node.right?.type === "Literal"
        && node.right.value === 0
        && node.left?.type === "CallExpression"
        && node.left.callee?.type === "Identifier"
        && node.left.callee.name === "Number"
        && (node.left.arguments || []).some(exprMentionsTokenField)
      ) {
        errors.push(`Token coercion guard: src/${norm}:L${node.loc?.start?.line || 0} uses Number(...) || 0 on a token field; use safeNonNegFinite() from src/adapters/transcript-usage-core.js`);
      }
    });
  }
  return errors;
}

function astHasYmdRegex(node) {
  let hit = false;
  walkAst(node, (n) => {
    if (hit) return;
    if (n.type === "Literal" && n.regex && /^\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$$/.test(n.regex.pattern)) {
      hit = true;
    }
  });
  return hit;
}

export function checkNoUtcDateParseYmd(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!/\bDate\.parse\s*\(/.test(code)) continue;
    const isMemoryDateModule = norm === "core/memory-query-core.js" || /^dream\/[^/]+\.js$/.test(norm);
    const ast = parseModuleAst(code);
    const flaggedLines = new Set();
    const walk = (node, inYmdGuard = false, parent = null) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, inYmdGuard, parent);
        return;
      }
      if (typeof node.type !== "string") return;
      const isDateParse = node.type === "CallExpression"
        && node.callee?.type === "MemberExpression"
        && node.callee.object?.type === "Identifier"
        && node.callee.object.name === "Date"
        && propertyName(node.callee.property, node.callee.computed) === "parse";
      const isFiniteWrap = parent?.type === "CallExpression"
        && parent.callee?.type === "MemberExpression"
        && parent.callee.object?.type === "Identifier"
        && parent.callee.object.name === "Number"
        && propertyName(parent.callee.property, parent.callee.computed) === "isFinite";
      if (isDateParse && !isFiniteWrap && (isMemoryDateModule || inYmdGuard)) {
        const line = node.loc?.start?.line || 0;
        if (!flaggedLines.has(line)) {
          flaggedLines.add(line);
          errors.push(`UTC Date.parse guard: src/${norm}:L${line} uses Date.parse() on a YYYY-MM-DD calendar date; use parseLocalDateMs() from src/core/memory-query-core.js`);
        }
      }
      if (node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||")) {
        walk(node.left, inYmdGuard, node);
        walk(node.right, node.operator === "&&" ? (inYmdGuard || astHasYmdRegex(node.left)) : inYmdGuard, node);
        return;
      }
      if (node.type === "IfStatement") {
        walk(node.test, inYmdGuard, node);
        walk(node.consequent, inYmdGuard || astHasYmdRegex(node.test), node);
        if (node.alternate) walk(node.alternate, inYmdGuard, node);
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
        if (v && typeof v === "object") walk(v, inYmdGuard, node);
      }
    };
    walk(ast, false, null);
  }
  return errors;
}

const AGENT_SUBPROCESS_FILE_RE = /^(?:adapters\/|drivers\/|delegation[^/]*\.js$|acp-runner\.js$|llm\.js$)/;

export function checkAgentSubprocessBoundary(filesByRel) {
  const errors = [];
  const childProcessModule = (v) => v === "child_process" || v === "node:child_process";
  const spawnMethods = /^(?:spawn|execFile)$/;
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!AGENT_SUBPROCESS_FILE_RE.test(norm)) continue;
    if (!/child_process|\.kill\s*\(/.test(code)) continue;
    const ast = parseModuleAst(code);
    const rawCalls = new Map();
    const namespaces = new Set();
    walkAst(ast, (node) => {
      if (node.type === "ImportDeclaration" && childProcessModule(node.source?.value)) {
        for (const sp of node.specifiers || []) {
          if (sp.type === "ImportSpecifier") {
            const name = sp.imported?.name || "";
            if (spawnMethods.test(name)) rawCalls.set(sp.local.name, name);
          } else {
            namespaces.add(sp.local.name);
          }
        }
      }
      if (
        node.type === "VariableDeclarator"
        && node.init?.type === "CallExpression"
        && node.init.callee?.name === "require"
        && childProcessModule(node.init.arguments?.[0]?.value)
      ) {
        if (node.id.type === "Identifier") namespaces.add(node.id.name);
        if (node.id.type === "ObjectPattern") {
          for (const prop of node.id.properties || []) {
            const name = propertyName(prop.key, prop.computed);
            if (spawnMethods.test(name) && prop.value?.type === "Identifier") rawCalls.set(prop.value.name, name);
          }
        }
      }
    });
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = node.callee;
      const rawFn = callee?.type === "Identifier"
        ? rawCalls.get(callee.name)
        : callee?.type === "MemberExpression" && namespaces.has(callee.object?.name)
          ? propertyName(callee.property, callee.computed)
          : "";
      if (rawFn && spawnMethods.test(rawFn)) {
        errors.push(`Agent subprocess guard: src/${norm}:L${node.loc?.start?.line || 0} calls raw ${rawFn}(); use spawnCli() / execCli() from src/security.js`);
      }
      if (
        callee?.type === "MemberExpression"
        && propertyName(callee.property, callee.computed) === "kill"
        && !(callee.object?.type === "Identifier" && callee.object.name === "process")
      ) {
        errors.push(`Agent subprocess guard: src/${norm}:L${node.loc?.start?.line || 0} calls bare .kill(); use killChildProcess() from src/security.js`);
      }
    });
  }
  return errors;
}

function extractFrozenStringArray(ast, constName) {
  const keys = new Set();
  walkAst(ast, (node) => {
    if (
      node.type !== "VariableDeclarator"
      || node.id?.type !== "Identifier"
      || node.id.name !== constName
    ) return;
    const arr = node.init?.type === "CallExpression"
      && node.init.callee?.type === "MemberExpression"
      && node.init.callee.object?.name === "Object"
      && propertyName(node.init.callee.property, node.init.callee.computed) === "freeze"
      ? node.init.arguments?.[0]
      : node.init;
    if (arr?.type !== "ArrayExpression") return;
    for (const el of arr.elements || []) {
      if (el?.type === "Literal" && typeof el.value === "string") keys.add(el.value);
    }
  });
  return keys;
}

export function checkLocalConfigKeysSync(filesByRel) {
  const errors = [];
  const dbSource = filesByRel?.["tracking/local-state-db.js"];
  if (!dbSource) return errors;
  const dbAst = parseModuleAst(dbSource);
  const registered = new Set([
    ...extractFrozenStringArray(dbAst, "LOCAL_CONFIG_KEYS"),
    ...extractFrozenStringArray(dbAst, "LOCAL_CONFIG_DERIVED_KEYS"),
  ]);
  if (!registered.size) {
    errors.push("Local config sync guard: could not read LOCAL_CONFIG_KEYS from src/tracking/local-state-db.js");
    return errors;
  }
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!code.includes("setLocalConfig") && !code.includes("local_config")) continue;
    const ast = parseModuleAst(code);
    walkAst(ast, (node) => {
      if (node.type === "CallExpression") {
        const calleeName = node.callee?.type === "Identifier"
          ? node.callee.name
          : (node.callee?.type === "MemberExpression" ? propertyName(node.callee.property, node.callee.computed) : "");
        if (calleeName === "setLocalConfig" && node.arguments?.[1]?.type === "ObjectExpression") {
          for (const prop of node.arguments[1].properties || []) {
            if (prop.type !== "Property" || (prop.computed && prop.key?.type !== "Literal")) continue;
            const key = prop.key?.type === "Identifier" ? prop.key.name : String(prop.key?.value ?? "");
            if (key && !registered.has(key)) {
              errors.push(`Local config sync drift: src/${norm}:L${prop.loc?.start?.line || 0} writes unregistered key "${key}" via setLocalConfig(); register it in LOCAL_CONFIG_KEYS or LOCAL_CONFIG_DERIVED_KEYS in src/tracking/local-state-db.js`);
            }
          }
        }
      }
      const sqlRaw = node.type === "Literal" && typeof node.value === "string"
        ? node.value
        : node.type === "TemplateElement"
          ? node.value?.raw || ""
          : "";
      if (sqlRaw && /FROM\s+local_config\b/i.test(sqlRaw)) {
        for (const m of sqlRaw.matchAll(/key\s+IN\s*\(([^)]+)\)/gi)) {
          for (const km of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
            if (!registered.has(km[1])) {
              errors.push(`Local config sync drift: src/${norm}:L${node.loc?.start?.line || 0} queries unregistered key "${km[1]}" from local_config; register it in LOCAL_CONFIG_KEYS or LOCAL_CONFIG_DERIVED_KEYS in src/tracking/local-state-db.js`);
            }
          }
        }
      }
    });
  }
  return errors;
}

export function checkNoModuleLevelI18n(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (norm === "i18n.js" || norm.startsWith("locales/") || norm.startsWith("context-core/")) continue;
    if (!/\b(?:t|tr)\s*\(/.test(code)) continue;
    const ast = parseModuleAst(code);
    const hasI18nImport = ast.body.some((stmt) =>
      stmt.type === "ImportDeclaration"
      && typeof stmt.source?.value === "string"
      && /(?:^|\/)i18n\.js$/.test(stmt.source.value)
      && (stmt.specifiers || []).some((sp) => sp.type === "ImportSpecifier" && sp.imported?.name === "t")
    );
    if (!hasI18nImport) continue;
    const localNames = new Set();
    for (const stmt of ast.body) {
      if (stmt.type !== "ImportDeclaration" || !/(?:^|\/)i18n\.js$/.test(String(stmt.source?.value || ""))) continue;
      for (const sp of stmt.specifiers || []) {
        if (sp.type === "ImportSpecifier" && sp.imported?.name === "t" && sp.local?.name) localNames.add(sp.local.name);
      }
    }
    const walkTop = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walkTop(item);
        return;
      }
      if (typeof node.type !== "string") return;
      if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return;
      if (node.type === "CallExpression" && node.callee?.type === "Identifier" && localNames.has(node.callee.name)) {
        errors.push(`Module-level i18n call in src/${norm}:L${node.loc?.start?.line || 0}: ${node.callee.name}() runs before setLanguage(); store raw key and translate lazily inside a function`);
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
        if (v && typeof v === "object") walkTop(v);
      }
    };
    walkTop(ast);
  }
  return errors;
}

/**
 * Prevent hardcoded `"agent-deck-project-task-board"` view-type strings outside its canonical owner.
 */
export function checkViewTypeSingleSource(filesByRel) {
  const OWNER = "projects/attention-model.js";
  const TARGET = "agent-deck-project-task-board";
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (norm === OWNER || !code || !code.includes("agent-deck-project-task-board")) continue;
    let ast;
    try {
      ast = parseModuleAst(code);
    } catch {
      continue;
    }
    walkAst(ast, (node) => {
      if (node.type === "Literal" && node.value === TARGET) {
        errors.push(`View type single-source violation: src/${norm}:L${node.loc?.start?.line || 0} hardcodes "${TARGET}"; import PROJECT_TASK_BOARD_TYPE from src/${OWNER}.`);
      } else if (node.type === "TemplateLiteral" && getJsStaticStringValue(node) === TARGET) {
        errors.push(`View type single-source violation: src/${norm}:L${node.loc?.start?.line || 0} hardcodes "${TARGET}"; import PROJECT_TASK_BOARD_TYPE from src/${OWNER}.`);
      }
    });
  }
  return errors;
}
