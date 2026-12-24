// Vault-relative paths only. Host IO, settings mutation and migration live outside this module.
import { normalizeDataDir, normalizeSafeVaultPath, normalizeVaultPath } from "./infra/platform.js";

// 3-bucket layout (`归档/` sorts first so users immediately locate completed tasks).
const directories = {
  archiveDir: "归档",
  doneDir: "归档",
  answersDir: "归档/对话",
  conversationsDir: "归档/对话",
  worklogDir: "归档/工作日志",
  exportsDir: "归档/导出",
  memoryDir: "记忆",
  sharedDir: "共享记忆",
  flowDir: "流转",
  draftsDir: "流转/派发",
  tasksDir: "流转/任务",
  handoffDir: "流转/交接",
};

export const LEGACY_DIRECTORIES = Object.freeze({
  draftsDir: "派发",
  handoffDir: "交接",
  answersDir: "Answers",
  conversationsDir: "Conversations",
  exportsDir: "Exports",
  worklogDir: "工作日志",
  tasksDir: "任务",
  doneDir: "done",
  localesDir: "locales",
});

const LEAF_DIR_KEYS = [
  "answersDir",
  "conversationsDir",
  "worklogDir",
  "exportsDir",
  "memoryDir",
  "sharedDir",
  "draftsDir",
  "tasksDir",
  "handoffDir",
];

const files = {
  overview: "长期记忆.md", workbench: "工作台.md", audit: "安全审计.md",
  changedDrafts: "派发-已改动.md", diagnostics: "diagnostics-latest.json",
};

export const MEMORY_INDEX_FILE = "索引.md";
export const MEMORY_LOG_FILE = "log.md";
export const MEMORY_RULES_FILE = "提取规则.md";
export const MEMORY_PROFILE_FILE = "常驻画像.md";
export const MEMORY_PUBLISHED_FILE = "_published.md";
export const MEMORY_BTW_FEED_FILE = "_btw-feed.md";
export const MEMORY_ARCHIVE_SUBDIR = "archive";

export function memoryPaths(dir) {
  return {
    memoryDir: dir, memoryBase: dir + ".base", memoryHealth: dir + "-体检.md",
    memoryIndex: dir + "/" + MEMORY_INDEX_FILE, memoryProfile: dir + "/" + MEMORY_PROFILE_FILE,
    memoryLog: dir + "/" + MEMORY_LOG_FILE, memoryRules: dir + "/" + MEMORY_RULES_FILE,
    memoryFeed: dir + "/" + MEMORY_BTW_FEED_FILE, memoryArchive: dir + "/" + MEMORY_ARCHIVE_SUBDIR,
  };
}

/**
 * Return pre-3-bucket vault-relative paths under `root` for backward compatibility and consolidation.
 * @param {string} [root]
 * @returns {Record<string, string>}
 */
export function legacyDataPaths(root = "Agent Deck") {
  const cleanRoot = normalizeDataDir(root) || "Agent Deck";
  const out = { root: cleanRoot };
  for (const [key, name] of Object.entries(LEGACY_DIRECTORIES)) out[key] = cleanRoot + "/" + name;
  out.doneArchive = out.doneDir + "/已完成任务.md";
  return out;
}

/**
 * @param {any} [settings]
 * @returns {Record<string, string>}
 */
export function resolveDataPaths(settings = {}) {
  const root = normalizeDataDir(settings?.dataDir) || "Agent Deck";
  const paths = { root };
  for (const [key, name] of Object.entries(directories)) paths[key] = root + "/" + name;
  for (const [key, name] of Object.entries(files)) paths[key] = root + "/" + name;
  const dream = settings?.dream;
  Object.assign(paths, memoryPaths(normalizeSafeVaultPath(dream?.dir) || paths.memoryDir));
  paths.overview = normalizeSafeVaultPath(dream?.path) || paths.overview;
  paths.sharedDir = normalizeSafeVaultPath(dream?.share?.dir) || paths.sharedDir;
  paths.doneArchive = normalizeSafeVaultPath(settings?.doneArchivePath) || paths.archiveDir + "/已完成任务.md";
  paths.localesDir = legacyDataPaths(root).localesDir;
  paths.localeTemplate = paths.localesDir + "/template.json";
  return paths;
}

export const DEFAULT_PATHS = Object.freeze(resolveDataPaths());

/** Return leaf managed directories and exact files (both 3-bucket and legacy) without sweeping umbrella parent folders. */
export function managedDataPaths(paths) {
  const legacy = legacyDataPaths(paths.root);
  const dirs = [...new Set([
    ...LEAF_DIR_KEYS.map(key => paths[key]),
    ...Object.keys(LEGACY_DIRECTORIES).map(key => legacy[key]),
  ].filter(Boolean))];
  const managedFiles = [...new Set([
    ...Object.keys(files).map(key => paths[key]),
    paths.doneArchive,
    legacy.doneArchive,
    paths.memoryBase,
    paths.memoryHealth,
  ].filter(Boolean))];
  return { dirs, files: managedFiles };
}

const demoPrefixes = ["功能示例-", "Welcome-"];
const starterFiles = ["新手上手指南.md", "Quick-Start-Guide.md"];
export function demoPath(settings, english, version) {
  return resolveDataPaths(settings).root + "/" + demoPrefixes[english ? 1 : 0] + version + ".md";
}

export function starterGuidePath(settings, english) {
  return resolveDataPaths(settings).root + "/" + starterFiles[english ? 1 : 0];
}

export function isDemoFile(name) {
  if (name.includes("/") || name.includes("\\")) return false;
  const low = name.toLowerCase();
  if (starterFiles.some(file => low === file.toLowerCase())) return true;
  return demoPrefixes.some(prefix =>
    name.length > prefix.length + 3 && low.startsWith(prefix.toLowerCase()) && /\.md$/i.test(name));
}

export function isDraftPath(path, settings, insensitive = false) {
  const key = p => insensitive ? normalizeVaultPath(p).toLowerCase() : normalizeVaultPath(p);
  const current = resolveDataPaths(settings);
  const draftDirs = [
    DEFAULT_PATHS.draftsDir,
    current.draftsDir,
    legacyDataPaths(DEFAULT_PATHS.root).draftsDir,
    legacyDataPaths(current.root).draftsDir,
  ];
  return draftDirs.some(dir => key(path).startsWith(key(dir) + "/"));
}
