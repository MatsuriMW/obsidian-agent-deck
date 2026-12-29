import fs from "node:fs";

import path from "node:path";

import { DEFAULT_ROOT, parseModuleAst, walkAst } from "./ast-primitives.mjs";

export function walkJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(abs, out);
    else if (ent.name.endsWith(".js")) out.push(abs);
  }
  return out.sort();
}

export function extractPluginApiObjectKeys(mainSource) {
  const ast = parseModuleAst(mainSource);
  const keys = [];
  walkAst(ast, (node) => {
    if (
      node.type === "AssignmentExpression"
      && node.left?.type === "MemberExpression"
      && node.left.object?.type === "ThisExpression"
      && node.left.property?.name === "api"
      && node.right?.type === "CallExpression"
      && node.right.arguments?.[0]?.type === "ObjectExpression"
    ) {
      for (const prop of node.right.arguments[0].properties || []) {
        const k = prop.key?.name || prop.key?.value;
        if (k) keys.push(k);
      }
    }
  });
  return keys;
}

export function extractClientCommandNames(clientBridgeSource) {
  const ast = parseModuleAst(clientBridgeSource);
  const names = new Set();
  walkAst(ast, (node) => {
    if (
      node.type === "FunctionDeclaration"
      && node.id?.name === "applyClientCommand"
    ) {
      walkAst(node.body, (inner) => {
        if (
          inner.type === "BinaryExpression"
          && inner.operator === "==="
          && inner.left?.type === "Identifier"
          && inner.left.name === "action"
          && inner.right?.type === "Literal"
          && typeof inner.right.value === "string"
        ) {
          names.add(inner.right.value);
        }
      });
    }
  });
  return [...names].sort();
}

export function checkHostAndProtocolContracts({
  mainSource,
  clientBridgeSource,
  pluginApiMethods,
  pluginApiMetaKeys,
  clientBridgeCommands,
  hostCapabilityKeys,
  createHostCapabilities,
}) {
  const errors = [];
  if (typeof mainSource === "string" && Array.isArray(pluginApiMethods)) {
    const actualKeys = new Set(extractPluginApiObjectKeys(mainSource));
    const expectedKeys = new Set([...pluginApiMethods, ...(pluginApiMetaKeys || [])]);
    for (const k of [...actualKeys].sort()) {
      if (!expectedKeys.has(k)) {
        errors.push(`Plugin API contract drift: this.api exposes undocumented key "${k}" not listed in PLUGIN_API_METHODS/META`);
      }
    }
    for (const k of [...expectedKeys].sort()) {
      if (!actualKeys.has(k)) {
        errors.push(`Plugin API contract drift: expected key "${k}" missing from this.api in src/main.js`);
      }
    }
  }
  if (typeof clientBridgeSource === "string" && Array.isArray(clientBridgeCommands)) {
    const actualCmds = new Set(extractClientCommandNames(clientBridgeSource));
    const expectedCmds = new Set(clientBridgeCommands);
    for (const c of [...actualCmds].sort()) {
      if (!expectedCmds.has(c)) {
        errors.push(`ClientBridge command drift: action "${c}" in applyClientCommand() missing from CLIENT_BRIDGE_COMMANDS`);
      }
    }
    for (const c of [...expectedCmds].sort()) {
      if (!actualCmds.has(c)) {
        errors.push(`ClientBridge command drift: CLIENT_BRIDGE_COMMANDS("${c}") not handled in applyClientCommand()`);
      }
    }
  }
  if (typeof createHostCapabilities === "function" && Array.isArray(hostCapabilityKeys)) {
    const actualCaps = new Set(Object.keys(createHostCapabilities({}) || {}));
    const expectedCaps = new Set(hostCapabilityKeys);
    for (const k of [...actualCaps].sort()) {
      if (!expectedCaps.has(k)) {
        errors.push(`Host capability drift: createHostCapabilities() key "${k}" missing from HOST_CAPABILITY_KEYS`);
      }
    }
    for (const k of [...expectedCaps].sort()) {
      if (!actualCaps.has(k)) {
        errors.push(`Host capability drift: HOST_CAPABILITY_KEYS("${k}") missing from createHostCapabilities()`);
      }
    }
  }
  return errors;
}

export function checkSpecAndVersionSync(root, actualSrcRels, versionMap) {
  const errors = [];
  const archPath = path.join(root, "docs/specs/architecture-and-boundaries.md");
  const contractsPath = path.join(root, "docs/specs/data-and-markdown-contracts.md");
  if (!fs.existsSync(archPath) || !fs.existsSync(contractsPath)) {
    errors.push("Missing docs/specs/architecture-and-boundaries.md or data-and-markdown-contracts.md");
    return errors;
  }
  const archText = fs.readFileSync(archPath, "utf8");
  const contractsText = fs.readFileSync(contractsPath, "utf8");

  // 1. Bidirectional src/ module sync in architecture-and-boundaries.md + ghost-path guard across all docs/specs/*.md
  for (const rel of actualSrcRels) {
    if (!archText.includes(`\`src/${rel}\``)) {
      errors.push(`Spec sync drift: src/${rel} missing from docs/specs/architecture-and-boundaries.md`);
    }
  }
  const specsDir = path.join(root, "docs", "specs");
  const docRels = [
    "AGENTS.md",
    "docs/README.md",
    "docs/task-workflow.zh-CN.md",
    ...fs.readdirSync(specsDir).filter((f) => f.endsWith(".md")).sort().map((f) => `docs/specs/${f}`),
  ];
  for (const docRel of docRels) {
    const docAbs = path.join(root, ...docRel.split("/"));
    if (!fs.existsSync(docAbs)) continue;
    const docText = docRel === "docs/specs/architecture-and-boundaries.md"
      ? archText
      : docRel === "docs/specs/data-and-markdown-contracts.md"
        ? contractsText
        : fs.readFileSync(docAbs, "utf8");
    const docDir = path.dirname(docAbs);
    const referenced = [...new Set(
      [...docText.matchAll(/`((?:src|scripts|test|formal)\/[a-zA-Z0-9._/-]+\.(?:js|mjs|cjs|css|swift|c|h|md|tla))`/g)]
        .map((m) => m[1])
        .filter((p) => !p.includes("*") && !p.includes("<") && !p.includes("{")),
    )].sort();
    for (const rel of referenced) {
      if (!fs.existsSync(path.join(root, ...rel.split("/")))) {
        errors.push(`Spec ghost entry: ${docRel} references ${rel} which does not exist`);
      }
    }
    let inFence = false;
    const lines = docText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, "");
      for (const m of stripped.matchAll(/\[[^\]]*\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
        const target = m[1];
        if (/^(?:https?:|mailto:|obsidian:|file:|sidecar:|#)/.test(target)) continue;
        if (!fs.existsSync(path.resolve(docDir, target))) {
          errors.push(`Doc broken link: ${docRel}:${i + 1} -> (${target})`);
        }
      }
    }
  }

  const specs = new Map([
    ["architecture-and-boundaries.md", archText],
    ["data-and-markdown-contracts.md", contractsText],
  ]);
  for (const docRel of fs.readdirSync(specsDir).filter((f) => f.endsWith(".md")).sort()) {
    const docAbs = path.join(specsDir, docRel);
    const docText = docRel === "architecture-and-boundaries.md"
      ? archText
      : docRel === "data-and-markdown-contracts.md"
        ? contractsText
        : fs.readFileSync(docAbs, "utf8");
    let inFence = false;
    const lines = docText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      for (const m of line.matchAll(/`ASSET_VERSION\s*=\s*\d+`/g)) {
        errors.push(`Spec version drift: docs/specs/${docRel}:${i + 1} uses shorthand ${m[0]}; write the full constant name (e.g. MEMORY_QUERY_ASSET_VERSION / MEMORY_MCP_ASSET_VERSION)`);
      }
    }
  }
  for (const [name, expected] of Object.entries(versionMap)) {
    const field = name === "PLUGIN_API_VERSION" ? "this\\.api[^\\n]*?\\bversion\\s*:"
      : name === "CLIENT_BRIDGE_SCHEMA_VERSION" ? "\\bschemaVersion\\s*=" : `\\b${name}\\s*=`;
    const pattern = new RegExp(`${field}\\s*(\\d+)\\b`, "g");
    let found = false;
    for (const [file, source] of specs) {
      for (const [, written] of source.matchAll(pattern)) {
        found = true;
        if (Number(written) !== expected) {
          errors.push(`Spec version drift: ${file} lists ${name}=${written} (actual ${expected})`);
        }
      }
    }
    if (!found) errors.push(`Spec version drift: ${name}=${expected} is missing from docs/specs/`);
  }

  return errors;
}

export const ASSET_MAX_BYTES = 800 * 1024;
export const LEGACY_LARGE_ASSETS = new Set([
  "assets/demo.gif",
  "assets/ai-record-operations-demo.gif",
]);
// Preserved on main so already-generated showcase notes from Agent Deck <= 1.20.2 keep loading raw GitHub URLs.
export const LEGACY_SHOWCASE_ASSETS = new Set([
  "assets/agents.png",
  "assets/project-workbench.en.png",
]);
const FORBIDDEN_ASSET_VIDEO_RE = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;
const ASSET_REF_RE = /(?<![a-zA-Z0-9_-])assets\/([a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+)/g;

function walkAssetFiles(dir, root, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".DS_Store") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAssetFiles(abs, root, out);
    else out.push(path.relative(root, abs).replace(/\\/g, "/"));
  }
  return out.sort();
}

function walkMarkdownFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMarkdownFiles(abs, out);
    else if (ent.name.endsWith(".md")) out.push(abs);
  }
  return out.sort();
}

export function checkAssetHygiene(root = DEFAULT_ROOT) {
  const assetsDir = path.join(root, "assets");
  if (!fs.existsSync(assetsDir)) return [];

  const assetRels = walkAssetFiles(assetsDir, root);
  if (!assetRels.length) return [];

  const referenced = new Set();
  const addRefsFromText = (text) => {
    for (const m of String(text || "").matchAll(ASSET_REF_RE)) {
      referenced.add(`assets/${m[1]}`);
    }
  };

  const srcDir = path.join(root, "src");
  if (fs.existsSync(srcDir)) {
    for (const abs of walkJsFiles(srcDir)) {
      const code = fs.readFileSync(abs, "utf8");
      addRefsFromText(code);
    }
  }

  for (const name of ["README.md", "README.zh-CN.md", "CHANGELOG.md"]) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) addRefsFromText(fs.readFileSync(p, "utf8"));
  }
  for (const abs of walkMarkdownFiles(path.join(root, "docs", "wiki"))) {
    addRefsFromText(fs.readFileSync(abs, "utf8"));
  }

  const errors = [];
  for (const rel of assetRels) {
    const abs = path.join(root, rel);
    if (FORBIDDEN_ASSET_VIDEO_RE.test(rel)) {
      errors.push(`Asset media guard: ${rel} is a video; host videos on GitHub Releases instead of committing them.`);
      continue;
    }
    const size = fs.statSync(abs).size;
    if (size > ASSET_MAX_BYTES && !LEGACY_LARGE_ASSETS.has(rel)) {
      errors.push(
        `Asset size guardrail: ${rel} is ${(size / 1024).toFixed(1)}KB (limit ${(ASSET_MAX_BYTES / 1024).toFixed(0)}KB); compress to WebP or host on GitHub Releases.`,
      );
    }
    if (!referenced.has(rel) && !LEGACY_SHOWCASE_ASSETS.has(rel)) {
      errors.push(
        `Orphan asset: ${rel} is not referenced by src/, README, Wiki, or CHANGELOG; remove unused assets with trash to prevent repo bloat.`,
      );
    }
  }
  return errors;
}

export const DOC_SIZE_CAPS = Object.freeze({
  "AGENTS.md": 14 * 1024,
  "docs/task-workflow.zh-CN.md": 16 * 1024,
  "docs/specs/architecture-and-boundaries.md": 36 * 1024,
  "docs/specs/data-and-markdown-contracts.md": 24 * 1024,
  "docs/specs/context-protocol.zh-CN.md": 22 * 1024,
  "docs/specs/design-language-and-ui.md": 14 * 1024,
  "docs/specs/lint-formal-proofs.md": 12 * 1024,
  "docs/specs/pitfalls-and-lessons.md": 14 * 1024,
  "docs/specs/acp-integration.zh-CN.md": 8 * 1024,
});

export const DOC_MAX_PROSE_LINE_CHARS = 700;

export function checkDocBloat(
  root = DEFAULT_ROOT,
  { caps = DOC_SIZE_CAPS, maxLineChars = DOC_MAX_PROSE_LINE_CHARS } = {},
) {
  const errors = [];
  for (const [rel, maxBytes] of Object.entries(caps)) {
    const abs = path.join(root, ...rel.split("/"));
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
      errors.push(`Doc size bloat: ${rel} is ${bytes}B (cap ${maxBytes}B)`);
    }
    let inFence = false;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (line.trim().startsWith("|")) continue;
      if (line.length > maxLineChars) {
        errors.push(`Doc prose line bloat: ${rel}:${i + 1} is ${line.length} chars (cap ${maxLineChars} chars)`);
      }
    }
  }
  return errors;
}

const WIKI_LANG_LINK_RE = /\[(?:English|中文)\]\(([A-Za-z0-9._-]+)\)/g;
const WIKI_REL_ASSET_RE = /(?:src=["']|!\[[^\]]*\]\()assets\//;
const README_WIKI_URL_RE = /https:\/\/github\.com\/MatsuriMW\/obsidian-agent-deck\/wiki\/([A-Za-z0-9._-]+)(?:#[^\s)\]"'>]*)?/g;

export function checkWikiHygiene(root = DEFAULT_ROOT) {
  const wikiDir = path.join(root, "docs", "wiki");
  if (!fs.existsSync(wikiDir)) return [];

  const files = fs.readdirSync(wikiDir).filter((f) => f.endsWith(".md")).sort();
  if (!files.length) return [];

  const pages = new Set(files.map((f) => f.replace(/\.md$/, "")));
  const contentFiles = files.filter((f) => f !== "_Sidebar.md");
  const contentSet = new Set(contentFiles);
  const errors = [];

  for (const file of contentFiles) {
    if (file.endsWith(".en.md")) {
      const zhFile = `${file.slice(0, -6)}.md`;
      if (!contentSet.has(zhFile)) {
        errors.push(`Wiki parity violation: docs/wiki/${file} is missing Chinese counterpart docs/wiki/${zhFile}`);
      }
    } else {
      const enFile = `${file.slice(0, -3)}.en.md`;
      if (!contentSet.has(enFile)) {
        errors.push(`Wiki parity violation: docs/wiki/${file} is missing English counterpart docs/wiki/${enFile}`);
      }
    }
  }

  const sidebarPath = path.join(wikiDir, "_Sidebar.md");
  if (fs.existsSync(sidebarPath)) {
    const sidebarText = fs.readFileSync(sidebarPath, "utf8");
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const file of contentFiles) {
      const page = file.replace(/\.md$/, "");
      const linkRe = new RegExp(`(?:\\\\?\\||\\()${escapeRegExp(page)}(?:\\]\\]|\\))`);
      if (!linkRe.test(sidebarText)) {
        errors.push(`Wiki sidebar drift: docs/wiki/${file} is not linked in docs/wiki/_Sidebar.md`);
      }
    }
  }

  for (const file of files) {
    const lines = fs.readFileSync(path.join(wikiDir, file), "utf8").split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, "");
      for (const m of stripped.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const inner = m[1];
        if (inner.includes("#^")) continue;
        const pipeParts = inner.split(/\\?\|/);
        if (pipeParts.length < 2) continue;
        const target = pipeParts[1].split("#")[0].trim();
        if (target && !target.startsWith("#") && !pages.has(target)) {
          errors.push(`Wiki broken link: docs/wiki/${file}:${i + 1} -> [[...|${target}]] (missing docs/wiki/${target}.md)`);
        }
      }
      if (i === 0) {
        for (const m of stripped.matchAll(WIKI_LANG_LINK_RE)) {
          if (!pages.has(m[1])) {
            errors.push(`Wiki broken link: docs/wiki/${file}:1 -> (${m[1]}) (missing docs/wiki/${m[1]}.md)`);
          }
        }
      }
      if (WIKI_REL_ASSET_RE.test(stripped)) {
        errors.push(`Wiki relative asset: docs/wiki/${file}:${i + 1} uses relative assets/ path (GitHub Wiki requires full CDN/raw URL)`);
      }
    }
  }

  for (const readmeName of ["README.md", "README.zh-CN.md"]) {
    const readmePath = path.join(root, readmeName);
    if (!fs.existsSync(readmePath)) continue;
    const readmeText = fs.readFileSync(readmePath, "utf8");
    for (const m of readmeText.matchAll(README_WIKI_URL_RE)) {
      const slug = m[1];
      if (!pages.has(slug)) {
        errors.push(`README broken wiki link: ${readmeName} references missing docs/wiki/${slug}.md`);
      } else if (readmeName === "README.md" && !slug.endsWith(".en") && pages.has(`${slug}.en`)) {
        errors.push(`README wiki language mismatch: README.md links to ${slug} instead of ${slug}.en`);
      }
    }
  }

  return errors;
}

/**
 * Validate declarative docs/feature-map.json integrity and referenced paths.
 */
export function checkFeatureMap(root = DEFAULT_ROOT) {
  const mapPath = path.join(root, "docs", "feature-map.json");
  if (!fs.existsSync(mapPath)) return [];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch (err) {
    return [`Feature map invalid JSON: docs/feature-map.json (${err.message})`];
  }
  const features = Array.isArray(data?.features) ? data.features : null;
  if (!features || !features.length) {
    return ["Feature map error: docs/feature-map.json must contain a non-empty features array"];
  }
  const errors = [];
  const seenIds = new Set();
  for (const f of features) {
    const id = String(f?.id || "").trim();
    if (!id) {
      errors.push("Feature map error: feature entry missing id");
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Feature map error: duplicate feature id "${id}"`);
    }
    seenIds.add(id);
    for (const field of ["owners", "testSuites"]) {
      const list = Array.isArray(f[field]) ? f[field] : [];
      for (const p of list) {
        if (typeof p !== "string" || !p.trim()) continue;
        if (!fs.existsSync(path.join(root, ...p.split("/")))) {
          errors.push(`Feature map broken path: [${id}].${field} -> ${p}`);
        }
      }
    }
    if (typeof f.formalModel === "string" && f.formalModel.trim()) {
      if (!fs.existsSync(path.join(root, ...f.formalModel.split("/")))) {
        errors.push(`Feature map broken path: [${id}].formalModel -> ${f.formalModel}`);
      }
    }
  }
  return errors;
}

/**
 * Verify every dependency and optionalDependency declared in `package-lock.json`
 * resolves to an existing ancestor `node_modules/<dep>` entry inside `packages`.
 * Catches cross-npm-version omissions (e.g. npm 11 dropping `@emnapi/*` needed by npm 10).
 * @param {string | Record<string, any>} [rootOrLock]
 * @returns {string[]}
 */
export function checkLockfileIntegrity(rootOrLock = DEFAULT_ROOT) {
  let lock = null;
  if (typeof rootOrLock === "string") {
    const lockPath = path.join(rootOrLock, "package-lock.json");
    if (!fs.existsSync(lockPath)) return [];
    try {
      lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    } catch (err) {
      return [`Lockfile integrity error: failed to parse package-lock.json (${err?.message || err})`];
    }
  } else if (rootOrLock && typeof rootOrLock === "object") {
    lock = rootOrLock;
  }
  const pkgs = lock?.packages;
  if (!pkgs || typeof pkgs !== "object") return [];
  const hasPkg = (fromKey, dep) => {
    let dir = fromKey;
    for (;;) {
      const cand = dir ? `${dir}/node_modules/${dep}` : `node_modules/${dep}`;
      if (Object.prototype.hasOwnProperty.call(pkgs, cand)) return true;
      if (!dir) return false;
      const idx = dir.lastIndexOf("/node_modules/");
      dir = idx >= 0 ? dir.slice(0, idx) : "";
    }
  };
  const errors = [];
  for (const [pkgKey, meta] of Object.entries(pkgs)) {
    if (!meta || typeof meta !== "object") continue;
    for (const field of ["dependencies", "optionalDependencies"]) {
      const deps = meta[field];
      if (!deps || typeof deps !== "object") continue;
      for (const dep of Object.keys(deps)) {
        if (!hasPkg(pkgKey, dep)) {
          errors.push(`Lockfile integrity violation: ${pkgKey || "<root>"} ${field}.${dep} is missing from package-lock.json packages`);
        }
      }
    }
  }
  return errors;
}
