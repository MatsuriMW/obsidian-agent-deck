// Pure Node Direct Recall Hook engine (CLI hook verbs + DeepSeek Harness Cordis pre-step plugin).
// Reuses `context-assembler.js`, deduplicates by `task_id || session_id`, and emits redacted telemetry.
// Zero Obsidian / Electron / i18n dependencies. Fails open so client turns are never blocked.

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeAtomicSync } from "../infra/platform.js";
import { normalizeRelPath, readPluginConfig, realPathSafe, resolveVault } from "./config.js";
import { cx, resolveContextLang } from "./lang.js";
import { resolveContextScope } from "./context-assembler.js";
import { mergeHitStats, readExternalHitStats, recordExternalHits, recordMcpCall } from "./mcp-telemetry.js";
import { activeMemories, buildMemoryProfile, loadMemories, searchMemories, sourceLink } from "./memory-ops.js";
import { formatProjectGlossary, loadProjectGlossary, matchGlossary, withGlossaryAliases } from "./project-glossary.js";
import { loadVaultAliasMap } from "./vault-ops.js";

export function inferProjectFromCwd(vault, cwd = "", opts = {}) {
  const { projectName, isCodeProject } = resolveContextScope(vault, { cwd, configDir: opts.configDir || "" });
  return { projectName, isCodeProject };
}

export const DSH_RECALL_HOOK_ID = "agent-deck-memory-hook";
export const DSH_HOOK_SOURCE_KIND = "agent-deck-memory";
export const DSH_HOOK_INJECT = {
  agents: { required: false },
  workingDirectory: { required: false },
};

const HOOK_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HOOK_STATE_MAX_FILES = 50;
const MIN_PROMPT_RECALL_CHARS = 12;
const HOOK_STATE_VERSION = 3;

function defaultHookStateDir({ homeDir = "", stateDir = "" } = {}) {
  if (stateDir) return path.resolve(stateDir);
  const home = homeDir ? path.resolve(homeDir) : os.homedir();
  return path.join(home, ".agent-deck", "hook-state");
}

function safeStateKey(rawKey = "") {
  const raw = String(rawKey || "").trim() || "default";
  const clean = raw.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 10);
  if (!clean) return `s-${hash}`;
  return clean.length > 48 ? `${clean.slice(0, 48)}-${hash}` : `${clean}-${hash}`;
}

function recallScope(vault, configDir, project, taskId = "") {
  return createHash("sha256").update(JSON.stringify([realPathSafe(vault), configDir, project, taskId])).digest("hex").slice(0, 16);
}

function emptyHookState(now = Date.now()) {
  return { version: HOOK_STATE_VERSION, injectedIds: [], profileSent: false, discoverySent: false, updatedAt: now };
}

export function loadHookState(stateId, opts = {}) {
  const dir = defaultHookStateDir(opts);
  const filePath = path.join(dir, `${safeStateKey(stateId)}.json`);
  const now = opts.nowMs || Date.now();
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== HOOK_STATE_VERSION || (opts.scope && parsed.scope !== opts.scope)) return emptyHookState(now);
    const updatedAt = Number(parsed.updatedAt) || 0;
    if (updatedAt && now - updatedAt > HOOK_STATE_TTL_MS) return emptyHookState(now);
    return {
      version: HOOK_STATE_VERSION,
      injectedIds: Array.isArray(parsed.injectedIds) ? [...new Set(parsed.injectedIds.map(String).filter(Boolean))] : [],
      profileSent: Boolean(parsed.profileSent),
      discoverySent: Boolean(parsed.discoverySent),
      updatedAt: updatedAt || now,
    };
  } catch {
    return emptyHookState(now);
  }
}

function pruneHookStateDir(dir, now) {
  try {
    const files = fs.readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => {
        const p = path.join(dir, n);
        try { return { path: p, mtimeMs: fs.statSync(p).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < files.length; i++) {
      if (i >= HOOK_STATE_MAX_FILES || now - files[i].mtimeMs > HOOK_STATE_TTL_MS) {
        try { fs.rmSync(files[i].path, { force: true }); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function saveHookState(stateId, state, opts = {}) {
  const dir = defaultHookStateDir(opts);
  const filePath = path.join(dir, `${safeStateKey(stateId)}.json`);
  const now = opts.nowMs || Date.now();
  const payload = {
    version: HOOK_STATE_VERSION,
    scope: opts.scope || "",
    injectedIds: [...new Set((state?.injectedIds || []).map(String).filter(Boolean))].slice(-200),
    profileSent: Boolean(state?.profileSent),
    discoverySent: Boolean(state?.discoverySent),
    updatedAt: now,
  };
  writeAtomicSync(filePath, JSON.stringify(payload));
  pruneHookStateDir(dir, now);
  return filePath;
}

function compactMemoryBullet(entry, { why = [], lang = "zh" } = {}) {
  const isEn = lang === "en";
  const proj = entry.project ? ` [${entry.project}]` : "";
  const verified = entry.verified ? (isEn ? " (verified)" : "（已确认）") : "";
  const src = (entry.sources || []).map(sourceLink).find(Boolean);
  const srcHint = src ? (isEn ? ` · source: ${src}` : ` · 来源：${src}`) : "";
  const whyHint = why.length ? (isEn ? ` (matched: ${why.slice(0, 3).join(", ")})` : `（命中：${why.slice(0, 3).join("、")}）`) : "";
  const kindLbl = isEn ? (entry.kind || entry.type) : (entry.type || entry.kind);
  return isEn
    ? `- ${kindLbl}${verified}${proj}: ${entry.text}${whyHint}${srcHint}`
    : `- ${kindLbl}${verified}${proj}：${entry.text}${whyHint}${srcHint}`;
}

function recallBlock(header, entries, maxChars, { injectedIds = new Set(), lang = "zh" } = {}) {
  if (maxChars <= header.length) return { text: "", ids: [] };
  const formatLine = (entry) => compactMemoryBullet(entry, { why: entry.why, lang });
  const lines = [header];
  const ids = [];
  let size = header.length;
  for (const entry of entries) {
    if (entry.id && injectedIds.has(entry.id)) continue;
    const line = formatLine(entry);
    if (size + line.length + 1 > maxChars) continue;
    lines.push(line);
    if (entry.id) ids.push(entry.id);
    size += line.length + 1;
  }
  const omitted = entries.length - (lines.length - 1);
  const hint = cx(lang, `（${omitted} 条受预算限制，可按需检索。）`, `(${omitted} omitted due to budget; search if needed.)`);
  if (omitted && lines.length > 1 && size + 1 + hint.length <= maxChars) lines.push(hint);
  return { text: lines.length > 1 ? lines.join("\n") : "", ids };
}

export function runSessionStartRecall({
  vault = "",
  cwd = "",
  sessionId = "",
  taskId = "",
  configDir = "",
  stateDir = "",
  traceDir = "",
  indexDir = "",
  homeDir = "",
  client = "",
  nowMs = Date.now(),
} = {}) {
  const t0 = Date.now();
  if (!vault || !fs.existsSync(vault)) {
    return { injected: false, text: "", memoryIds: [], projectName: "", isCodeProject: null };
  }
  const scopeInfo = resolveContextScope(vault, { cwd, taskRef: taskId, configDir });
  const active = activeMemories(loadMemories(vault, { configDir }).entries);
  const pluginCfg = readPluginConfig(vault, { configDir });
  const lang = resolveContextLang({ config: pluginCfg, env: process.env });
  const baseStats = pluginCfg?.dream?.hitStats || null;
  const hitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir }));
  const dedupKey = scopeInfo.taskId || sessionId || "";
  const stateOpts = { stateDir, homeDir, nowMs, scope: recallScope(vault, configDir, scopeInfo.projectName, scopeInfo.taskId) };
  const state = loadHookState(dedupKey, stateOpts);
  const profile = buildMemoryProfile(active, {
    projectName: scopeInfo.projectName,
    projectScopedDynamic: Boolean(scopeInfo.domainName),
    isCodeProject: scopeInfo.isCodeProject,
    maxStatic: 6,
    maxDynamic: 4,
    maxChars: 900,
    hitStats,
    nowMs,
  });

  const staticBlock = recallBlock(
    cx(
      lang,
      "常驻个人画像与偏好（[记忆] 自动注入；与本次明确指令冲突时以本次为准）：",
      "Static user profile & preferences (auto-injected [memory]; current instructions take precedence):",
    ),
    profile.staticEntries, 620, { lang },
  );
  const dynamicBlock = recallBlock(
    cx(
      lang,
      `近期活跃上下文（近 14 天沉淀${scopeInfo.projectName ? ` · 项目 ${scopeInfo.projectName}` : ""}）：`,
      `Recent active context (last 14 days${scopeInfo.projectName ? ` · project ${scopeInfo.projectName}` : ""}):`,
    ),
    profile.dynamicEntries, 420, { lang },
  );
  const memoryIds = [...staticBlock.ids, ...dynamicBlock.ids];
  if (dedupKey) {
    state.profileSent = Boolean(staticBlock.text || dynamicBlock.text);
    state.injectedIds = [...new Set([...state.injectedIds, ...memoryIds])];
    saveHookState(dedupKey, state, stateOpts);
  }
  const text = [staticBlock.text, dynamicBlock.text].filter(Boolean).join("\n\n");
  recordMcpCall({
    source: "hook",
    client,
    tool: "hook_session_start",
    mode: "session-start",
    scope: "all",
    project: scopeInfo.projectName,
    taskId: scopeInfo.taskId,
    zeroHit: !memoryIds.length,
    resultCount: memoryIds.length,
    hitIds: memoryIds,
    outputChars: text.length,
    latencyMs: Date.now() - t0,
  }, { traceDir, nowMs });
  if (memoryIds.length) {
    recordExternalHits(vault, memoryIds, { indexDir, source: "hook", tool: "hook_session_start", nowMs });
  }
  return { injected: Boolean(text), text, memoryIds, projectName: scopeInfo.projectName, isCodeProject: scopeInfo.isCodeProject };
}

export function runPromptRecall({
  vault = "",
  cwd = "",
  sessionId = "",
  taskId = "",
  prompt = "",
  configDir = "",
  stateDir = "",
  traceDir = "",
  indexDir = "",
  homeDir = "",
  client = "",
  maxHits = 3,
  maxChars = 900,
  nowMs = Date.now(),
} = {}) {
  const t0 = Date.now();
  const cleanPrompt = String(prompt || "").trim();
  if (!vault || !fs.existsSync(vault) || cleanPrompt.length < MIN_PROMPT_RECALL_CHARS || /^[/!]/.test(cleanPrompt)) {
    return { injected: false, text: "", memoryIds: [], mode: "skip", projectName: "" };
  }
  const scopeInfo = resolveContextScope(vault, { cwd, taskRef: taskId, configDir });
  const dedupKey = scopeInfo.taskId || sessionId || "";
  const stateOpts = { stateDir, homeDir, nowMs, scope: recallScope(vault, configDir, scopeInfo.projectName, scopeInfo.taskId) };
  const state = dedupKey ? loadHookState(dedupKey, stateOpts) : emptyHookState(nowMs);
  const active = activeMemories(loadMemories(vault, { configDir }).entries);
  const pluginCfg = readPluginConfig(vault, { configDir });
  const lang = resolveContextLang({ config: pluginCfg, env: process.env });
  const baseStats = pluginCfg?.dream?.hitStats || null;
  const hitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir }));
  let aliasMap = null;
  try { aliasMap = loadVaultAliasMap(vault, { configDir, disableFts: true }); } catch { aliasMap = null; }

  const glossary = scopeInfo.projectName ? loadProjectGlossary(vault, scopeInfo.projectName, { configDir }) : null;
  aliasMap = withGlossaryAliases(aliasMap, glossary);
  const terms = formatProjectGlossary(glossary, matchGlossary(glossary, cleanPrompt), { maxChars: Math.min(420, maxChars), lang });
  const hits = searchMemories(active, cleanPrompt, maxHits, {
    project: scopeInfo.projectName,
    domainName: scopeInfo.domainName,
    isCodeProject: scopeInfo.isCodeProject,
    automatic: true,
    aliasMap,
    excludeIds: state.injectedIds,
    hitStats,
    nowMs,
  });

  if (hits.length || terms) {
    const { text: memoryText, ids: memoryIds } = recallBlock(
      cx(
        lang,
        "相关长期记忆（按当前问题召回，影响判断时标出 [记忆]）：",
        "Relevant memories (recalled for this prompt; cite [memory] if used):",
      ),
      hits.map(({ entry, why }) => ({ ...entry, why })),
      maxChars - (terms ? terms.length + 2 : 0),
      { injectedIds: new Set(state.injectedIds), lang },
    );
    const text = [terms, memoryText].filter(Boolean).join("\n\n");
    if (dedupKey && text) {
      state.injectedIds = [...new Set([...state.injectedIds, ...memoryIds])];
      saveHookState(dedupKey, state, stateOpts);
    }
    recordMcpCall({
      source: "hook",
      client,
      tool: "hook_prompt_recall",
      mode: "recall",
      scope: "all",
      project: scopeInfo.projectName,
      taskId: scopeInfo.taskId,
      query: cleanPrompt,
      zeroHit: !memoryIds.length && !terms,
      resultCount: memoryIds.length,
      hitIds: memoryIds,
      outputChars: text.length,
      latencyMs: Date.now() - t0,
    }, { traceDir, nowMs });
    if (memoryIds.length) {
      recordExternalHits(vault, memoryIds, { indexDir, source: "hook", tool: "hook_prompt_recall", nowMs });
    }
    return { injected: Boolean(text), text, memoryIds, mode: "recall", projectName: scopeInfo.projectName };
  }

  if (dedupKey && !state.discoverySent && !state.profileSent) {
    state.discoverySent = true;
    saveHookState(dedupKey, state, stateOpts);
    const tip = cx(
      lang,
      "提示：当前工作区已连接 agent-deck-memory，开工可调用 context_brief 拉齐交接态与长期记忆，或按需查笔记原文。",
      "Tip: agent-deck-memory is connected for this workspace. Call context_brief to load handoff state and relevant memories, or inspect notes on demand.",
    );
    recordMcpCall({
      source: "hook",
      client,
      tool: "hook_prompt_recall",
      mode: "discovery",
      scope: "all",
      project: scopeInfo.projectName,
      taskId: scopeInfo.taskId,
      query: cleanPrompt,
      zeroHit: true,
      resultCount: 0,
      outputChars: tip.length,
      latencyMs: Date.now() - t0,
    }, { traceDir, nowMs });
    return { injected: true, text: tip, memoryIds: [], mode: "discovery", projectName: scopeInfo.projectName };
  }

  return { injected: false, text: "", memoryIds: [], mode: "skip", projectName: scopeInfo.projectName };
}

function deepFreeze(obj) {
  if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) deepFreeze(val);
  return obj;
}

function createDshRecallMessage(text) {
  return deepFreeze({
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: {
      kind: DSH_HOOK_SOURCE_KIND,
      form: "snapshot",
      sections: [{ name: DSH_HOOK_SOURCE_KIND, text }],
    },
  });
}

function latestHumanPrompt(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "user") continue;
    const kind = msg?.source?.kind;
    if (kind && kind !== "user") continue;
    const content = msg.content;
    const text = Array.isArray(content)
      ? content.filter((b) => b && b.type === "text").map((b) => b.text || "").join("")
      : String(content || "");
    if (text.trim()) return { index: i, text: text.trim() };
  }
  return { index: -1, text: "" };
}

function alreadyInjectedAfterLatestHuman(messages = [], lastHumanIdx = -1) {
  const start = lastHumanIdx >= 0 ? lastHumanIdx + 1 : 0;
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.source?.kind === DSH_HOOK_SOURCE_KIND) return true;
  }
  return false;
}

// DeepSeek Harness Cordis 插件入口（配合 Claude Code CLI hook 共同服务首批自动召回客户端）。
export function applyDshRecallHook(ctx, config = {}) {
  if (!ctx || typeof ctx.on !== "function") return;
  ctx.on("agent/pre-step", async (event, next) => {
    const decision = await next();
    try {
      if (!decision || decision.kind === "reject" || event?.signal?.aborted) return decision;
      if (event?.step !== 1 || !Array.isArray(decision.messages) || !decision.messages.length) return decision;
      const hdr = event?.agent?.session?.header;
      if (hdr?.parentSession || Number(hdr?.delegationDepth) > 0) return decision;
      const latestHuman = latestHumanPrompt(decision.messages);
      if (alreadyInjectedAfterLatestHuman(decision.messages, latestHuman.index)) return decision;

      const vault = config.vaultPath ? path.resolve(config.vaultPath) : resolveVault();
      if (!vault || !fs.existsSync(vault)) return decision;
      const configDir = normalizeRelPath(config.configDir || "");
      const stateDir = config.stateDir ? path.resolve(config.stateDir) : "";

      let cwd = "";
      try { cwd = await ctx.workingDirectory?.ensure?.(event.agent, event.signal); } catch { cwd = ""; }
      if (!cwd) cwd = String(hdr?.cwd || "");

      const sessionId = String(event?.agent?.session?.id || hdr?.id || `dsh-${Date.now()}`);
      const taskId = String(hdr?.taskId || "");
      const prompt = latestHuman.text || latestHumanPrompt(event?.messages || []).text;
      const { projectName } = inferProjectFromCwd(vault, cwd, { configDir });
      const state = loadHookState(taskId || sessionId, { stateDir, scope: recallScope(vault, configDir, projectName, taskId) });

      const blocks = [];
      if (!state.profileSent) {
        const prof = runSessionStartRecall({ vault, cwd, sessionId, taskId, configDir, stateDir, client: "dsh" });
        if (prof.injected && prof.text) blocks.push(prof.text);
      }
      if (prompt) {
        const rec = runPromptRecall({ vault, cwd, sessionId, taskId, prompt, configDir, stateDir, client: "dsh" });
        if (rec.injected && rec.text) blocks.push(rec.text);
      }
      const combined = blocks.join("\n\n").trim();
      if (!combined) return decision;
      return {
        ...decision,
        messages: [...decision.messages, createDshRecallMessage(combined)],
      };
    } catch {
      return decision;
    }
  }, { prepend: true });
}
