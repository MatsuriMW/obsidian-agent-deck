// Project workbench facade: team presets, copilot task planning, memory briefs, and re-exports.

import { AGENTS, AGENT_ORDER, truncate } from "../constants.js";
import { currentLanguage, t } from "../i18n.js";
import { hasAgentCapability } from "../agent-registry.js";
import { destinations } from "../delegation/workflow.js";
import * as J from "../journal/index.js";
import { resolveRoleAgent } from "./session-groups.js";
import { extractScopeTokens } from "./fractal-board-model.js";
import { extractJsonObject } from "./workbench-wave-model.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export * from "./session-groups.js";
export * from "./fractal-board-model.js";
export * from "./workbench-wave-model.js";

const DEFAULT_TEAM_PRESETS = [
  {
    id: "fullstack",
    name: "全栈开发小队",
    desc: "架构与后端 + 功能与集成 + 探索与批处理",
    roles: [
      { id: "arch", label: "架构与后端", preferredAgent: "codex", hint: "接口设计、核心逻辑、单测验证" },
      { id: "impl", label: "功能与集成", preferredAgent: "claude", hint: "端到端实现、重构与联调收尾" },
      { id: "explore", label: "探索与批处理", preferredAgent: "opencode", hint: "代码检索、辅助脚本、文档草稿" },
    ],
  },
  {
    id: "debug",
    name: "排错重构小队",
    desc: "根因定位 + 补丁与测试 + 交叉复核",
    roles: [
      { id: "triage", label: "根因定位", preferredAgent: "claude", hint: "复现问题、梳理调用链与边界" },
      { id: "fix", label: "补丁与测试", preferredAgent: "codex", hint: "最小化修复并补齐回归测试" },
      { id: "review", label: "交叉复核", preferredAgent: "dsh", hint: "边界检查与回归风险审查" },
    ],
  },
  {
    id: "research",
    name: "调研与文档小队",
    desc: "方案设计 + 资料整理 + 校对执行",
    roles: [
      { id: "design", label: "方案设计", preferredAgent: "claude", hint: "拆解思路、梳理结构与关键结论" },
      { id: "gather", label: "资料整理", preferredAgent: "antigravity", hint: "对比分析、信息提炼与补充" },
      { id: "polish", label: "校对与执行", preferredAgent: "qoder", hint: "细节检查与规范输出" },
    ],
  },
  {
    id: "deep-research",
    name: "深度研报小队",
    desc: "信源检索 + 交叉求证 + 洞察综合",
    roles: [
      { id: "scout", label: "信源检索", preferredAgent: "opencode", hint: "搜集一手文献、数据口径与正反案例" },
      { id: "verify", label: "交叉求证", preferredAgent: "codex", hint: "核对引文出处、事实边界与逻辑漏洞" },
      { id: "synth", label: "洞察综合", preferredAgent: "claude", hint: "提炼核心论点、搭建论证结构与结论" },
    ],
  },
  {
    id: "editorial",
    name: "深度写作小队",
    desc: "立意大纲 + 正文起草 + 审校润色",
    roles: [
      { id: "outline", label: "立意与大纲", preferredAgent: "claude", hint: "定核心观点、读者视角与章节节奏" },
      { id: "draft", label: "正文起草", preferredAgent: "antigravity", hint: "扩写论据案例、串联段落并保持口吻" },
      { id: "edit", label: "审校润色", preferredAgent: "qoder", hint: "精简冗余表达、打磨金句与标题钩子" },
    ],
  },
  {
    id: "duo-general",
    name: "双人通用协作",
    desc: "深度主力（方案/核心撰写） + 辅助与复核（检索/初稿/查漏）",
    roles: [
      { id: "lead", label: "深度主力", preferredAgent: "claude", hint: "核心思考、方案设计、关键内容撰写与把关" },
      { id: "assist", label: "辅助与复核", preferredAgent: "dsh", hint: "资料初筛、草稿整理、交叉查漏与快速验证" },
    ],
  },
];

export function delegableAgents(plugin) {
  return AGENT_ORDER.filter((id) => (resolveKernelContext(plugin).tracking?.agentEnabled ? resolveKernelContext(plugin).tracking.agentEnabled(id) : true) && hasAgentCapability(id, "delegate"));
}

export function limitAgentsFromSessions(sessions = []) {
  const limited = new Set();
  for (const s of sessions || []) {
    if (s?.agent && s.state === "limit") limited.add(s.agent);
  }
  return limited;
}

export function resolveTeamPresets(settings = {}) {
  const custom = settings?.projectTeams?.presets || {};
  const labelOf = (s) => ({
    "双人通用协作": t("双人通用协作"),
    "深度主力（方案/核心撰写） + 辅助与复核（检索/初稿/查漏）": t("深度主力（方案/核心撰写） + 辅助与复核（检索/初稿/查漏）"),
    "深度主力": t("深度主力"),
    "核心思考、方案设计、关键内容撰写与把关": t("核心思考、方案设计、关键内容撰写与把关"),
    "辅助与复核": t("辅助与复核"),
    "资料初筛、草稿整理、交叉查漏与快速验证": t("资料初筛、草稿整理、交叉查漏与快速验证"),
    "全栈开发小队": t("全栈开发小队"),
    "架构与后端 + 功能与集成 + 探索与批处理": t("架构与后端 + 功能与集成 + 探索与批处理"),
    "架构与后端": t("架构与后端"),
    "接口设计、核心逻辑、单测验证": t("接口设计、核心逻辑、单测验证"),
    "功能与集成": t("功能与集成"),
    "端到端实现、重构与联调收尾": t("端到端实现、重构与联调收尾"),
    "探索与批处理": t("探索与批处理"),
    "代码检索、辅助脚本、文档草稿": t("代码检索、辅助脚本、文档草稿"),
    "排错重构小队": t("排错重构小队"),
    "根因定位 + 补丁与测试 + 交叉复核": t("根因定位 + 补丁与测试 + 交叉复核"),
    "根因定位": t("根因定位"),
    "复现问题、梳理调用链与边界": t("复现问题、梳理调用链与边界"),
    "补丁与测试": t("补丁与测试"),
    "最小化修复并补齐回归测试": t("最小化修复并补齐回归测试"),
    "交叉复核": t("交叉复核"),
    "边界检查与回归风险审查": t("边界检查与回归风险审查"),
    "调研与文档小队": t("调研与文档小队"),
    "方案设计 + 资料整理 + 校对执行": t("方案设计 + 资料整理 + 校对执行"),
    "方案设计": t("方案设计"),
    "拆解思路、梳理结构与关键结论": t("拆解思路、梳理结构与关键结论"),
    "资料整理": t("资料整理"),
    "对比分析、信息提炼与补充": t("对比分析、信息提炼与补充"),
    "校对与执行": t("校对与执行"),
    "细节检查与规范输出": t("细节检查与规范输出"),
    "深度研报小队": t("深度研报小队"),
    "信源检索 + 交叉求证 + 洞察综合": t("信源检索 + 交叉求证 + 洞察综合"),
    "信源检索": t("信源检索"),
    "搜集一手文献、数据口径与正反案例": t("搜集一手文献、数据口径与正反案例"),
    "交叉求证": t("交叉求证"),
    "核对引文出处、事实边界与逻辑漏洞": t("核对引文出处、事实边界与逻辑漏洞"),
    "洞察综合": t("洞察综合"),
    "提炼核心论点、搭建论证结构与结论": t("提炼核心论点、搭建论证结构与结论"),
    "深度写作小队": t("深度写作小队"),
    "立意大纲 + 正文起草 + 审校润色": t("立意大纲 + 正文起草 + 审校润色"),
    "立意与大纲": t("立意与大纲"),
    "定核心观点、读者视角与章节节奏": t("定核心观点、读者视角与章节节奏"),
    "正文起草": t("正文起草"),
    "扩写论据案例、串联段落并保持口吻": t("扩写论据案例、串联段落并保持口吻"),
    "审校润色": t("审校润色"),
    "精简冗余表达、打磨金句与标题钩子": t("精简冗余表达、打磨金句与标题钩子"),
  }[s] || s);
  return DEFAULT_TEAM_PRESETS.map((preset) => {
    const saved = custom[preset.id];
    const roleOverrides = saved?.roleAgents || {};
    return {
      ...preset,
      name: labelOf(preset.name),
      desc: labelOf(preset.desc),
      roles: preset.roles.map((r) => ({
        ...r,
        label: labelOf(r.label),
        hint: labelOf(r.hint),
        preferredAgent: roleOverrides[r.id] || r.preferredAgent,
      })),
    };
  });
}

export function assignTeamToRoles(
  preset,
  { availableAgents = [], limitAgents = new Set(), uninstalledAgents = new Set(), overrides = {}, defaultDestinationFn } = {},
) {
  const usageCounts = new Map();
  return (preset?.roles || []).map((role) => {
    const chosen = overrides[role.id] || role.preferredAgent;
    const resolved = resolveRoleAgent(chosen, { availableAgents, limitAgents, uninstalledAgents, usageCounts });
    usageCounts.set(resolved.agent, (usageCounts.get(resolved.agent) || 0) + 1);
    const dests = destinations(resolved.agent);
    const defaultDest = defaultDestinationFn ? defaultDestinationFn(resolved.agent) : (dests.find((d) => d.id === "background")?.id || dests[0]?.id || "background");
    return {
      ...role,
      agent: resolved.agent,
      fallbackFrom: resolved.fallbackFrom,
      limited: resolved.limited,
      uninstalled: resolved.uninstalled,
      destination: defaultDest,
    };
  });
}

export function buildCopilotPlanPrompt({ goal = "", projectName = "", cwd = "", contextLines = [], roles = [], availableAgents = [], memoryBrief = "" } = {}) {
  const isEn = currentLanguage() === "en";
  const roleDesc = roles.map((r) => `- ${r.label} (${isEn ? "suggested" : "建议"} ${r.agent}): ${r.hint}`).join("\n");
  const agentsDesc = availableAgents.map((id) => `${id} (${AGENTS[id]?.name || id})`).join(", ");
  const ctx = contextLines.filter((l) => l && l.trim()).slice(-6).join("\n");
  if (isEn) {
    return [
      "You are the task decomposition copilot for the Project Workbench. Break the goal into 2–5 clear subtasks delegable to different agents. Output a single valid JSON object only (first char {, last char }), with no Markdown or extra text.",
      'JSON format: {"summary":"one-line project goal","subtasks":[{"title":"concise actionable title (<=36 chars)","role":"role label","agent":"agent_id","stage":1,"detail":"scope boundary and acceptance criteria (<=100 chars)"}]}',
      "Assignment & stage rules:\n- stage is the execution batch (1, 2, or 3): independent subtasks touching different files/sections use stage 1 (parallel); integration, testing, synthesis, or review depending on earlier batches use stage 2 (or 3).\n- Each detail must state clear ownership boundaries (avoid overlapping edits) and verifiable completion criteria.\n- agent must be chosen strictly from the available Agent IDs below; distribute roles across different agents when practical.",
      projectName ? `Project: ${projectName}` : "",
      cwd ? `Working directory: ${cwd}` : "",
      `Available Agent IDs (agent field must match): ${agentsDesc || "claude"}`,
      roleDesc ? `Current team roles:\n${roleDesc}` : "",
      ctx ? `Parent context:\n${ctx}` : "",
      memoryBrief ? `Memory brief (pitfalls & preferences):\n${memoryBrief}` : "",
      `Goal:\n${String(goal || "").trim()}`,
    ].filter(Boolean).join("\n\n");
  }
  return [
    "你是项目工作台的任务拆解副驾。请根据项目目标，拆解出 2 到 5 个可委派给不同 Agent 的清晰子任务，只输出一个合法 JSON 对象，第一个字符必须是 {，最后一个字符必须是 }，不要输出 Markdown 解释或多余文字。",
    'JSON 格式：{"summary":"一句话项目目标","subtasks":[{"title":"简洁可执行子任务标题（不超过36字）","role":"角色名","agent":"agent_id","stage":1,"detail":"范围边界与验收标准（不超过100字）"}]}',
    "分工与阶段规则：\n- stage 为执行批次（1、2 或 3）：彼此独立、不改同一文件/同一段落的子任务设为 stage: 1（并发执行）；依赖前一批产出的集成、测试、汇总或复核子任务设为 stage: 2（或 3）。\n- 每个子任务的 detail 写清职责范围边界（避免多人改同一处）与可验证的完成标准。\n- agent 必须严格从下方可用 Agent ID 中选择；不同角色尽量合理分派给小队里的不同 Agent。",
    projectName ? `项目名：${projectName}` : "",
    cwd ? `工作目录：${cwd}` : "",
    `可用 Agent ID（agent 字段必须从这里选）：${agentsDesc || "claude"}`,
    roleDesc ? `当前小队分工：\n${roleDesc}` : "",
    ctx ? `相关父级上下文：\n${ctx}` : "",
    memoryBrief ? `记忆库多视角预检简报（避坑与对齐偏好）：\n${memoryBrief}` : "",
    `待拆解目标：\n${String(goal || "").trim()}`,
  ].filter(Boolean).join("\n\n");
}

export function buildCopilotFixPrompt(previous = "", { availableAgents = [], goal = "" } = {}) {
  if (currentLanguage() === "en") {
    const agents = availableAgents.length ? `\nAvailable Agent IDs: ${availableAgents.join(", ")}` : "";
    const goalHint = String(goal || "").trim() ? `\nGoal reference: ${truncate(String(goal).replace(/\s+/g, " ").trim(), 160)}` : "";
    return `Your previous output was not valid JSON. Output a single valid JSON object only (first char {, last char }), with no extra text.\nFormat: {"summary":"one-line goal","subtasks":[{"title":"subtask title","role":"role label","agent":"agent_id","stage":1,"detail":"scope and acceptance criteria"}]}${agents}${goalHint}\n\nPrevious output:\n${String(previous || "").slice(0, 800)}`;
  }
  const agents = availableAgents.length ? `\n可用 Agent ID（agent 字段必须从中选择）：${availableAgents.join(", ")}` : "";
  const goalHint = String(goal || "").trim() ? `\n任务目标参考：${truncate(String(goal).replace(/\s+/g, " ").trim(), 160)}` : "";
  return `你上一次的输出不是合法 JSON。请严格重新输出一个合法 JSON 对象，第一个字符必须是 {，最后一个字符必须是 }，不要任何解释文字。\n格式：{"summary":"一句话项目目标","subtasks":[{"title":"子任务标题","role":"角色名","agent":"agent_id","stage":1,"detail":"范围边界与验收标准"}]}${agents}${goalHint}\n\n上一次输出：\n${String(previous || "").slice(0, 800)}`;
}

export function parseCopilotPlanResponse(raw, { availableAgents = ["claude"], roles = [], defaultAgent = "claude" } = {}) {
  let parsed = null;
  try { parsed = extractJsonObject(raw); } catch { return null; }
  if (!parsed || !Array.isArray(parsed.subtasks) || !parsed.subtasks.length) return null;
  const pool = availableAgents.length ? availableAgents : [defaultAgent || "claude"];
  const fallback = pool.includes(defaultAgent) ? defaultAgent : pool[0];
  const subtasks = parsed.subtasks
    .slice(0, 8)
    .map((item, idx) => {
      const title = truncate(String(item?.title || "").replace(/\s+/g, " ").trim(), 64);
      if (!title) return null;
      const roleName = String(item?.role || "").trim();
      const matchedRole = roles.find((r) => r.label === roleName || r.id === roleName) || roles[idx % Math.max(1, roles.length)];
      const rawAgent = String(item?.agent || "").trim().toLowerCase();
      const agent = pool.includes(rawAgent) ? rawAgent : (matchedRole && pool.includes(matchedRole.agent) ? matchedRole.agent : fallback);
      const rawStage = Number(item?.stage);
      const stage = Number.isFinite(rawStage) ? Math.min(3, Math.max(1, Math.round(rawStage))) : 1;
      return {
        checked: true,
        title,
        role: roleName || matchedRole?.label || t("协作任务"),
        roleId: matchedRole?.id || "",
        agent,
        stage,
        detail: String(item?.detail || "").replace(/\s+/g, " ").trim().slice(0, 200),
      };
    })
    .filter(Boolean);
  if (!subtasks.length) return null;
  return {
    summary: String(parsed.summary || "").trim(),
    subtasks,
  };
}

export function detectStageScopeOverlaps(subtasks = []) {
  const byStage = new Map();
  (subtasks || []).forEach((item, idx) => {
    if (!item || item.checked === false || !String(item.title || "").trim()) return;
    const stage = Math.min(3, Math.max(1, Number(item.stage) || 1));
    const tokens = Array.isArray(item.scopeTokens) && item.scopeTokens.length
      ? item.scopeTokens
      : extractScopeTokens(`${item.title || ""} ${item.detail || ""}`);
    if (!tokens.length) return;
    if (!byStage.has(stage)) byStage.set(stage, new Map());
    const fileMap = byStage.get(stage);
    for (const file of tokens) {
      const key = file.toLowerCase();
      if (!fileMap.has(key)) fileMap.set(key, { file, indices: [], titles: [] });
      const entry = fileMap.get(key);
      if (!entry.indices.includes(idx)) {
        entry.indices.push(idx);
        entry.titles.push(String(item.title || "").trim());
      }
    }
  });
  const overlaps = [];
  for (const [stage, fileMap] of [...byStage.entries()].sort((a, b) => a[0] - b[0])) {
    for (const entry of fileMap.values()) {
      if (entry.indices.length >= 2) overlaps.push({ stage, ...entry });
    }
  }
  return overlaps;
}

export function staggerConflictingStages(subtasks = []) {
  const next = (subtasks || []).map((item) => (item ? { ...item } : item));
  let movedCount = 0;
  for (let pass = 1; pass <= 2; pass++) {
    const claimed = new Set();
    for (const item of next) {
      if (!item || item.checked === false || !String(item.title || "").trim()) continue;
      const st = Math.min(3, Math.max(1, Number(item.stage) || 1));
      if (st !== pass) continue;
      const tokens = extractScopeTokens(`${item.title || ""} ${item.detail || ""}`).map((t0) => t0.toLowerCase());
      if (!tokens.length) continue;
      if (tokens.some((tok) => claimed.has(tok))) {
        item.stage = Math.min(3, st + 1);
        movedCount += 1;
      } else {
        for (const tok of tokens) claimed.add(tok);
      }
    }
  }
  return { subtasks: next, movedCount };
}

export function fallbackCopilotPlan({ goal = "", roles = [], defaultAgent = "claude" } = {}) {
  const lines = String(goal || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
  const activeRoles = roles.length ? roles : [{ label: t("主责执行"), agent: defaultAgent || "claude" }];
  if (lines.length >= 2) {
    return {
      summary: lines[0],
      subtasks: lines.slice(0, 8).map((line, i) => {
        const role = activeRoles[i % activeRoles.length];
        return { checked: true, title: truncate(line, 64), role: role.label, roleId: role.id || "", agent: role.agent || defaultAgent, stage: 1, detail: "" };
      }),
    };
  }
  const core = truncate(lines[0] || t("推进项目开发"), 36);
  return {
    summary: core,
    subtasks: activeRoles.map((role) => ({
      checked: true,
      title: `${role.label}：${core}`,
      role: role.label,
      roleId: role.id || "",
      agent: role.agent || defaultAgent,
      stage: 1,
      detail: role.hint || "",
    })),
  };
}

export function formatWorkbenchTasksMarkdown({ parentTitle = "", subtasks = [], indent = "", childIndentStr = "\t", includeParent = true, assignBlockIds = false } = {}) {
  const lines = [];
  const subIndent = `${indent}${childIndentStr}`;
  const detailIndent = `${subIndent}${childIndentStr}`;
  if (includeParent) {
    const parentId = assignBlockIds ? ` ^${J.makeBlockId("", "ad", "wb")}` : "";
    lines.push(`${indent}- TODO ${String(parentTitle || t("项目协同任务")).trim()}${parentId}`);
  }
  for (const item of subtasks) {
    if (!item || item.checked === false) continue;
    const title = String(item.title || "").trim();
    if (!title) continue;
    const mention = item.agent ? ` @${item.agent}` : "";
    const bid = assignBlockIds ? ` ^${J.makeBlockId("", item.agent || "ad", "wb")}` : "";
    lines.push(`${subIndent}- TODO ${title}${mention}${bid}`);
    if (item.detail && item.detail.trim()) {
      lines.push(`${detailIndent}- ${item.detail.trim()}`);
    }
  }
  return lines.join("\n");
}

/**
 * Insert a new top-level workbench task block into a journal/note:
 * places inside the active bounded section when present, otherwise appends cleanly at EOF.
 */
export function insertWorkbenchBlockLines(lines = [], inserted = []) {
  const out = [...lines];
  const activeEndIdx = out.findIndex((l) => l.trim() === "<!-- agent-deck:section:active:end -->");
  if (activeEndIdx >= 0) {
    let insertAt = activeEndIdx;
    while (insertAt > 0 && !out[insertAt - 1].trim()) insertAt -= 1;
    out.splice(insertAt, 0, ...inserted);
    return { lines: out, parentLine: insertAt };
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  if (out.length) out.push("");
  const parentLine = out.length;
  out.push(...inserted);
  return { lines: out, parentLine };
}

// 工作台副驾 4 槽位记忆简报（当前项目坑 / 常驻偏好 / 关联概念 / 近期动态），严控在 maxChars 内。
export function formatWorkbenchMemoryBrief({
  projectName = "",
  staticPicked = [],
  dynamicPicked = [],
  picked = [],
  details = [],
  maxChars = 400,
} = {}) {
  const seen = new Set();
  const normProj = String(projectName || "").trim().toLowerCase();
  const detailList = Array.isArray(details) ? details : [];
  const slots = [
    ["当前项目坑", detailList.filter((d) => d?.entry && (d.projectMatch || (normProj && String(d.entry.project || "").trim().toLowerCase() === normProj))).sort((a, b) => Number(b.entry.kind === "lesson") - Number(a.entry.kind === "lesson")).map((d) => d.entry)],
    ["常驻偏好", Array.isArray(staticPicked) ? staticPicked : []],
    ["关联概念", detailList.filter((d) => d?.entry && Array.isArray(d.why) && d.why.some((w) => w.startsWith("图谱:") || w.startsWith("别名:"))).map((d) => d.entry)],
    ["近期动态", [...(Array.isArray(dynamicPicked) ? dynamicPicked : []), ...(Array.isArray(picked) ? picked : [])]],
  ];
  const lines = [];
  let len = 0;
  for (const [label, list] of slots) {
    const items = [];
    for (const e of list) {
      if (!e?.text || (e.id && seen.has(e.id))) continue;
      if (e.id) seen.add(e.id);
      items.push(truncate(String(e.text).replace(/\s+/g, " ").trim(), 72));
      if (items.length >= 2) break;
    }
    if (!items.length) continue;
    const line = `- ${label}：${items.join("；")}`;
    const addLen = (lines.length ? 1 : 0) + line.length;
    if (len + addLen <= maxChars) {
      lines.push(line);
      len += addLen;
    } else if (!lines.length && maxChars > 24) {
      lines.push(truncate(line, maxChars));
      break;
    }
  }
  return lines.join("\n").slice(0, maxChars);
}
