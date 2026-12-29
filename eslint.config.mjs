import js from "@eslint/js";

const COMMON_RESTRICTED_SYNTAX = [
  {
    selector: "AssignmentExpression[left.type='MemberExpression'][left.property.name=/^(innerHTML|outerHTML)$/]",
    message: "Avoid raw innerHTML/outerHTML assignment; use Obsidian DOM helpers (createEl/createDiv/setText) or createElementNS.",
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: "Avoid raw insertAdjacentHTML(); use Obsidian DOM helpers instead.",
  },
  {
    selector: "MemberExpression:matches([property.name=/^(localStorage|sessionStorage)$/],[property.value=/^(localStorage|sessionStorage)$/])",
    message: "Do not use localStorage/sessionStorage; use Obsidian plugin data APIs or getLanguage() for UI locale.",
  },
  {
    selector: "ChainExpression > CallExpression[optional=false][callee.type='MemberExpression'][callee.optional=false][callee.property.name=/^(then|catch|finally)$/][callee.object.type='CallExpression']",
    message: "Do not chain .then()/.catch()/.finally() directly on an optional call chain (throws TypeError if callee returns undefined); wrap with Promise.resolve(...).catch(...) or use ?.catch?.(...).",
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(then|catch|finally)$/][callee.object.type='ChainExpression']",
    message: "Do not chain .then()/.catch()/.finally() directly on a parenthesized optional chain; wrap with Promise.resolve(...).catch(...).",
  },
];

const HOST_ADAPTER_SYNTAX_GUARDS = [
  {
    selector: "MemberExpression[object.name='navigator']:matches([property.name='clipboard'],[property.value='clipboard'])",
    message: "Use writeClipboard() from src/host/host-bridge.js instead of bare navigator.clipboard.",
  },
  {
    selector: "CallExpression > MemberExpression.callee[object.name='window']:matches([property.name='open'],[property.value='open'])",
    message: "Use openExternal() / openExternalAsync() from src/host/host-bridge.js instead of bare window.open().",
  },
  {
    selector: "BinaryExpression[operator='instanceof'][right.name=/^(MarkdownView|TFile|TFolder)$/]",
    message: "Use isMarkdownView()/isVaultFile()/isVaultFolder() from src/host/host-bridge.js instead of cross-realm instanceof.",
  },
  {
    selector: "BinaryExpression[operator='instanceof'][right.object.name='OB'][right.property.name=/^(MarkdownView|TFile|TFolder)$/]",
    message: "Use isMarkdownView()/isVaultFile()/isVaultFolder() from src/host/host-bridge.js instead of instanceof OB.*.",
  },
  {
    selector: "CallExpression[arguments.0.type='Literal'][arguments.0.value='electron']",
    message: "Use getElectronModule() / getElectronRemote() from src/host/host-bridge.js instead of direct electron require().",
  },
];

const OBSIDIAN_PATH_SYNTAX_RULES = [
  {
    selector: "Literal[value=/(^|[\\\\/])\\.obsidian([\\\\/]|$)/]",
    message: "Never hardcode '.obsidian' paths (breaks Outline Journal); use vaultConfigDir(app) or this.manifest.dir.",
  },
  {
    selector: "TemplateElement[value.raw=/(^|[\\\\/])\\.obsidian([\\\\/]|$)/]",
    message: "Never hardcode '.obsidian' in template literals (breaks Outline Journal); use vaultConfigDir(app) or this.manifest.dir.",
  },
];

const SIDEBAR_DETAILS_SYNTAX_GUARDS = [
  {
    selector: "MemberExpression[computed=true][object.property.name='details']:not([property.type='Literal'][property.raw=/^\\d+$/])",
    message: "Use readSidebarProjectDetail() / patchSidebarProjectDetail() from src/projects/folders.js instead of direct *.details[key] lookup (breaks Windows drive casing and /private aliases).",
  },
  {
    selector: "MemberExpression[computed=true][object.type='LogicalExpression'][object.left.property.name='details']:not([property.type='Literal'][property.raw=/^\\d+$/])",
    message: "Use readSidebarProjectDetail() / patchSidebarProjectDetail() from src/projects/folders.js instead of direct (*.details || {})[key] lookup (breaks Windows drive casing and /private aliases).",
  },
  {
    selector: "MemberExpression[computed=true][object.type='LogicalExpression'][object.left.type='Identifier'][object.left.name=/^(?:details|spDetails|sidebarDetails)$/]:not([property.type='Literal'][property.raw=/^\\d+$/])",
    message: "Use readSidebarProjectDetail() / patchSidebarProjectDetail() from src/projects/folders.js instead of direct (details || {})[key] lookup (breaks Windows drive casing and /private aliases).",
  },
  {
    selector: "MemberExpression[computed=true][object.type='Identifier'][object.name=/^(?:details|spDetails|sidebarDetails)$/]:not([property.type='Literal'][property.raw=/^\\d+$/])",
    message: "Use readSidebarProjectDetail() / patchSidebarProjectDetail() from src/projects/folders.js instead of direct details[key] lookup (breaks Windows drive casing and /private aliases).",
  },
];

const NORMALIZE_PATH_EQ_GUARDS = [
  {
    selector: "BinaryExpression:matches([operator='==='],[operator='!==']):matches([left.callee.name=/^(?:normalizeProjectFolder|normalizeProjectRoot|normalizeFsPath)$/]:not([right.type='Literal']),[right.callee.name=/^(?:normalizeProjectFolder|normalizeProjectRoot|normalizeFsPath)$/]:not([left.type='Literal']))",
    message: "Use sameFolder() or pathKey() instead of comparing normalizeProjectFolder()/normalizeProjectRoot()/normalizeFsPath() with === / !==.",
  },
];

const CONTEXT_CORE_RESTRICTED_GLOBALS = [
  { name: "window", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "document", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "navigator", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "localStorage", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "sessionStorage", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "HTMLElement", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "SVGElement", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "Notice", message: "Obsidian Notice is forbidden inside src/context-core." },
  { name: "activeDocument", message: "src/context-core must remain pure Node / host-agnostic." },
  { name: "activeWindow", message: "src/context-core must remain pure Node / host-agnostic." },
];

const CONTEXT_CORE_HOST_MODULE = "/^(?:obsidian|electron|(?:node:)?vm|@codemirror\\/.*|.*\\/i18n\\.js|.*\\/locales\\/.*)$/";
const CONTEXT_CORE_GLOBAL_RULE = ["error", {
  checkGlobalObject: true,
  globals: CONTEXT_CORE_RESTRICTED_GLOBALS,
}];

const CONTEXT_CORE_SYNTAX_RULES = [
  ...COMMON_RESTRICTED_SYNTAX,
  ...HOST_ADAPTER_SYNTAX_GUARDS,
  {
    selector: `CallExpression[callee.name='require'][arguments.0.value=${CONTEXT_CORE_HOST_MODULE}], ImportExpression[source.value=${CONTEXT_CORE_HOST_MODULE}]`,
    message: "src/context-core cannot load a host module through require() or import().",
  },
  {
    selector: "MemberExpression[object.name='app']",
    message: "src/context-core must never reference app.* (prevents host scanner false positives and keeps pure Node isolation).",
  },
  {
    selector: "CallExpression[callee.name='eval']",
    message: "eval() is forbidden in src/context-core.",
  },
  {
    selector: "NewExpression[callee.name='Function']",
    message: "new Function() is forbidden in src/context-core.",
  },
];

const OBSIDIAN_HOST_ALLOWLIST = [
  "src/host/**/*.js",
  "src/context-core/config.js",
];

const NODE_GLOBALS = {
  module: "readonly",
  process: "readonly",
  Buffer: "readonly",
  console: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  setInterval: "readonly",
  clearInterval: "readonly",
  setImmediate: "readonly",
  clearImmediate: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  TextEncoder: "readonly",
  TextDecoder: "readonly",
  AbortController: "readonly",
  AbortSignal: "readonly",
  fetch: "readonly",
  structuredClone: "readonly",
  Intl: "readonly",
  crypto: "readonly",
  performance: "readonly",
  queueMicrotask: "readonly",
};

const PLUGIN_RUNTIME_GLOBALS = {
  ...NODE_GLOBALS,
  require: "readonly",
  __dirname: "readonly",
  __filename: "readonly",
  window: "readonly",
  document: "readonly",
  navigator: "readonly",
  HTMLElement: "readonly",
  SVGElement: "readonly",
  Element: "readonly",
  Node: "readonly",
  NodeFilter: "readonly",
  MouseEvent: "readonly",
  KeyboardEvent: "readonly",
  DragEvent: "readonly",
  ClipboardEvent: "readonly",
  Event: "readonly",
  CustomEvent: "readonly",
  ResizeObserver: "readonly",
  MutationObserver: "readonly",
  IntersectionObserver: "readonly",
  requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly",
  getComputedStyle: "readonly",
  Audio: "readonly",
  AudioContext: "readonly",
  Blob: "readonly",
  File: "readonly",
  FileReader: "readonly",
  FormData: "readonly",
  Image: "readonly",
  DOMParser: "readonly",
  XMLSerializer: "readonly",
  Notification: "readonly",
  atob: "readonly",
  btoa: "readonly",
  createEl: "readonly",
  createDiv: "readonly",
  createSpan: "readonly",
  activeDocument: "readonly",
  activeWindow: "readonly",
  CSS: "readonly",
  globalThis: "readonly",
};

export default [
  {
    ignores: [
      "node_modules/**",
      "main.js",
      "styles.css",
      "scripts/memory-query.mjs",
      "scripts/memory-mcp.mjs",
      "assets/**",
      "demo-film/**",
      "demo-raw/**",
      "work/**",
      "docs/**",
      "src/native/**",
      "test/**",
    ],
  },
  js.configs.recommended,
  // 1. Base rules for all src/**/*.js
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: PLUGIN_RUNTIME_GLOBALS,
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
      "no-var": "error",
      "prefer-const": ["error", { destructuring: "all" }],
      "eqeqeq": ["error", "always", { null: "ignore" }],
      "no-console": ["error", { allow: ["warn", "error", "debug"] }],
      "no-empty": "error",
      "no-useless-assignment": "off",
      "no-useless-escape": "error",
      "no-irregular-whitespace": "error",
      "no-restricted-imports": ["error", {
        paths: [
          { name: "vm", message: "Do not use vm in runtime modules." },
          { name: "node:vm", message: "Do not use node:vm in runtime modules." },
        ],
      }],
    },
  },
  // 2. General plugin/UI modules: enforce host-bridge, safe DOM, zero hardcoded .obsidian, and normalized path lookups
  {
    files: ["src/**/*.js"],
    ignores: [
      "src/context-core/**/*.js",
      ...OBSIDIAN_HOST_ALLOWLIST,
      "src/main.js",
      "src/projects/folders.js",
      "src/delegation/harness-detect.js",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...COMMON_RESTRICTED_SYNTAX,
        ...HOST_ADAPTER_SYNTAX_GUARDS,
        ...OBSIDIAN_PATH_SYNTAX_RULES,
        ...SIDEBAR_DETAILS_SYNTAX_GUARDS,
        ...NORMALIZE_PATH_EQ_GUARDS,
      ],
    },
  },
  // 2b. Narrow owner allowlist for details[key] (project-folders owns canonical sidebar details; harness-detect owns probe map)
  {
    files: ["src/projects/folders.js", "src/delegation/harness-detect.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...COMMON_RESTRICTED_SYNTAX,
        ...HOST_ADAPTER_SYNTAX_GUARDS,
        ...OBSIDIAN_PATH_SYNTAX_RULES,
        ...NORMALIZE_PATH_EQ_GUARDS,
      ],
    },
  },
  // 3. src/main.js: host guards + require registerInterval() around setInterval()
  {
    files: ["src/main.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...COMMON_RESTRICTED_SYNTAX,
        ...HOST_ADAPTER_SYNTAX_GUARDS,
        ...OBSIDIAN_PATH_SYNTAX_RULES,
        ...SIDEBAR_DETAILS_SYNTAX_GUARDS,
        ...NORMALIZE_PATH_EQ_GUARDS,
        {
          selector: ":not(CallExpression[callee.property.name='registerInterval']) > CallExpression[callee.property.name='setInterval']",
          message: "Wrap plugin setInterval() inside this.registerInterval(...) so unload cleans up timers.",
        },
        {
          selector: ":not(CallExpression[callee.property.name='registerInterval']) > CallExpression[callee.name='setInterval']",
          message: "Wrap plugin setInterval() inside this.registerInterval(...) so unload cleans up timers.",
        },
      ],
    },
  },
  // 4. Allowlisted .obsidian discovery files under src/host/ (keep non-.obsidian DOM & host guards active)
  {
    files: ["src/host/**/*.js"],
    ignores: ["src/host/host-bridge.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...COMMON_RESTRICTED_SYNTAX,
        ...HOST_ADAPTER_SYNTAX_GUARDS,
        ...SIDEBAR_DETAILS_SYNTAX_GUARDS,
        ...NORMALIZE_PATH_EQ_GUARDS,
      ],
    },
  },
  // 5. src/host/host-bridge.js: sole owner of clipboard/openExternal/electron/instanceof guards
  {
    files: ["src/host/host-bridge.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...COMMON_RESTRICTED_SYNTAX,
        ...SIDEBAR_DETAILS_SYNTAX_GUARDS,
        ...NORMALIZE_PATH_EQ_GUARDS,
      ],
    },
  },
  // 6. Pure Node Context Core: zero Obsidian/Electron/CM6/i18n/app.*/DOM
  {
    files: ["src/context-core/**/*.js"],
    ignores: ["src/context-core/config.js"],
    languageOptions: {
      globals: NODE_GLOBALS,
    },
    rules: {
      "no-restricted-globals": CONTEXT_CORE_GLOBAL_RULE,
      "no-restricted-imports": ["error", {
        paths: [
          { name: "obsidian", message: "src/context-core cannot import obsidian." },
          { name: "electron", message: "src/context-core cannot import electron." },
          { name: "vm", message: "Do not use vm in src/context-core." },
          { name: "node:vm", message: "Do not use node:vm in src/context-core." },
          { name: "../i18n.js", message: "src/context-core cannot import i18n.js." },
        ],
        patterns: [
          { group: ["@codemirror/*"], message: "src/context-core cannot import CodeMirror." },
          { group: ["**/locales/**"], message: "src/context-core cannot import locales." },
        ],
      }],
      "no-restricted-syntax": ["error", ...CONTEXT_CORE_SYNTAX_RULES, ...OBSIDIAN_PATH_SYNTAX_RULES, ...NORMALIZE_PATH_EQ_GUARDS],
    },
  },
  {
    files: ["src/context-core/config.js"],
    languageOptions: {
      globals: NODE_GLOBALS,
    },
    rules: {
      "no-restricted-globals": CONTEXT_CORE_GLOBAL_RULE,
      "no-restricted-imports": ["error", {
        paths: [
          { name: "obsidian", message: "src/context-core cannot import obsidian." },
          { name: "electron", message: "src/context-core cannot import electron." },
          { name: "vm", message: "Do not use vm in src/context-core." },
          { name: "node:vm", message: "Do not use node:vm in src/context-core." },
          { name: "../i18n.js", message: "src/context-core cannot import i18n.js." },
        ],
        patterns: [
          { group: ["@codemirror/*"], message: "src/context-core cannot import CodeMirror." },
          { group: ["**/locales/**"], message: "src/context-core cannot import locales." },
        ],
      }],
      "no-restricted-syntax": ["error", ...CONTEXT_CORE_SYNTAX_RULES, ...NORMALIZE_PATH_EQ_GUARDS],
    },
  },
  // 7. Build & engineering scripts
  {
    files: ["esbuild.config.mjs", "eslint.config.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: NODE_GLOBALS,
    },
    rules: {
      "no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
      "no-var": "error",
      "prefer-const": ["error", { destructuring: "all" }],
    },
  },
];
