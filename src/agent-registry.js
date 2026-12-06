// Declarative Agent capability registry for Open-Closed extensibility.
import { AGENTS, AGENT_ORDER } from "./constants.js";

const CAPABILITIES = new Map([
  ["claude", {
    delegate: true,
    runnerKind: "claude",
    acp: false,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: false,
    permissionControl: true,
    archiveDetection: true,
    modelCatalog: true,
    autoOpenDesktopOnDone: true,
    waitDesktopUntilDone: true,
    sessionLinkScheme: "claude",
    desktopApp: { bundle: "com.anthropic.claudefordesktop", url: "claude://" },
    deepLink: (sid) => `claude://resume?session=${sid}`,
    cliSessionMode: "app",
    desktopOpenHonorCliOpen: true,
    cliResumeCmd: (sid) => `claude --resume ${sid}`,
    supportsTaskTodo: true,
    handlesInterruptMessage: true,
  }],
  ["codex", {
    delegate: true,
    runnerKind: "codex",
    acp: false,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: true,
    autoOpenDesktopOnDone: false,
    waitDesktopUntilDone: true,
    sessionLinkScheme: "codex",
    desktopApp: { bundle: "com.openai.codex", url: "codex://launch" },
    deepLink: (sid) => `codex://threads/${sid}`,
    cliSessionMode: "codex",
    desktopOpenHonorCliOpen: true,
    copyResumeCmd: (sid) => `codex resume ${sid}`,
    supportsTaskTodo: true,
  }],
  ["workbuddy", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: true,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "workbuddy",
    desktopApp: { bundle: "com.tencent.workbuddy.mac", url: "workbuddy://home" },
    deepLink: (sid) => `workbuddy://chat/${encodeURIComponent(sid)}`,
    cliSessionMode: "app",
    desktopHintKind: "paste",
    deckLinkTransports: ["cli"],
    supportsTaskTodo: true,
  }],
  // TeleAgent 没有 CLI / ACP：拖任务过去只做「复制 + 唤起客户端」，会话靠文本前缀认领。
  // 会话深链用 Deck 自己的 obsidian:// 协议（`teleai-cowork://` 的会话定位没核验到）。
  ["teleagent", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "", url: "teleai-cowork://" },
    desktopHintKind: "paste",
    copySidOnOpen: true,
  }],
  ["dsh", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp"],
    acpAutoApprove: true,
    acpDefaultModel: "dsh-default",
    acpDefaultEffort: "high",
    acpModelOptional: true,
    acpEffortOptional: false,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: false,
    continueInApp: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    sessionLinkScheme: "dsh",
    desktopApp: { bundle: "com.deepseek.dsh", url: "dsh://open" },
    deepLink: () => "dsh://open",
    desktopHintKind: "dsh",
    copySidOnOpen: true,
    supportsTaskTodo: true,
  }],
  ["antigravity", {
    delegate: true,
    runnerKind: "antigravity",
    acp: false,
    acpArgs: [],
    acpAutoApprove: true,
    acpDefaultModel: "antigravity-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: true,
    continueRequiresAcp: false,
    continueTransports: ["cli", "acp"],
    nonResumableTransports: ["acp"],
    deckLinkTransports: ["cli", "acp"],
    deckLinkLineRe: /obsidian:\/\/agent-deck\?do=open&agent=antigravity&sid=/,
    backgroundDefault: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    sessionLinkScheme: "antigravity",
    desktopApp: { bundle: "com.google.antigravity", url: "antigravity://" },
    deepLink: () => "antigravity://",
    cliSessionMode: "app",
    desktopOpenHonorCliOpen: true,
    copySidOnOpen: true,
  }],
  ["opencode", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp"],
    acpAutoApprove: true,
    acpDefaultModel: "opencode-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    autoOpenDesktopOnDone: true,
    waitDesktopUntilDone: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "ai.opencode.desktop", url: "opencode://" },
    copySidOnOpen: true,
    supportsTaskTodo: true,
  }],
  ["qoder", {
    delegate: true,
    runnerKind: "qoder",
    acp: false,
    desktopHandoffOnly: false,
    desktopUsesHandoff: true,
    terminalHandoff: true,
    continueInApp: false,
    permissionControl: true,
    archiveDetection: false,
    modelCatalog: true,
    autoOpenDesktopOnDone: false,
    waitDesktopUntilDone: true,
    backgroundDefault: true,
    desktopHintKind: "paste",
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "com.qoder.app", url: "qoder://" },
    cliSessionMode: "app",
    copySidOnOpen: true,
    supportsTaskTodo: true,
  }],
  ["hermes", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: [],
    acpAutoApprove: true,
    acpDefaultModel: "hermes-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: true,
    backgroundDefault: true,
    requiredClientApps: ["cli", "terminal"],
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: true,
    autoOpenDesktopOnDone: false,
    waitDesktopUntilDone: false,
    sessionLinkScheme: "obsidian",
    cliSessionMode: "app",
    copyResumeCmd: (sid) => `hermes --resume ${sid}`,
    supportsTaskTodo: true,
  }],
  ["minimax", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp"],
    acpAutoApprove: true,
    acpDefaultModel: "minimax-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: true,
    backgroundDefault: true,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: true,
    autoOpenDesktopOnDone: true,
    waitDesktopUntilDone: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "com.minimax.agent.cn", fallbackBundles: ["com.minimax.agent"], url: "minimax-cn://open" },
    cliSessionMode: "app",
    copyResumeCmd: (sid, app) => (app === "cli" ? `mcode --session ${sid}` : sid),
    supportsTaskTodo: true,
  }],
  ["qwenwork", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "qwenwork",
    desktopApp: { bundle: "cn.qwenwork.desktop.mac", url: "qwenwork-cn://" },
  }],
  ["cursor", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp"],
    acpAutoApprove: true,
    acpDefaultModel: "cursor-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    desktopUsesHandoff: true,
    handoffFallback: true,
    backgroundDefault: true,
    desktopHintKind: "paste",
    terminalHandoff: false,
    continueInApp: true,
    continueRequiresAcp: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    sessionLinkScheme: "cursor",
    desktopApp: { bundle: "com.todesktop.230313mzl4w4u92", url: "cursor://" },
  }],
  ["trae", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp", "serve"],
    acpAutoApprove: true,
    acpDefaultModel: "trae-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    desktopUsesHandoff: true,
    handoffFallback: true,
    backgroundDefault: true,
    desktopHintKind: "paste",
    terminalHandoff: false,
    continueInApp: true,
    continueRequiresAcp: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    sessionLinkScheme: "trae",
    desktopApp: { bundle: "cn.trae.app", fallbackBundles: ["com.trae.app", "com.trae.ide"], url: "trae-cn://" },
  }],
  ["grokbot", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "grokbot",
    desktopApp: { bundle: "com.anysphere.sand", url: "grokbot://" },
    idleDoneTimeoutSetting: "grokBotIdleDoneMin",
    reactivateRequiresArchivedDone: true,
    allowTitleFallbackOnNoProject: true,
    skipCrossDayOrigin: true,
  }],
  ["t3code", {
    delegate: true,
    runnerKind: "t3code",
    acp: false,
    desktopHandoffOnly: false,
    terminalHandoff: false,
    continueInApp: true,
    backgroundDefault: true,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: false,
    autoOpenDesktopOnDone: true,
    waitDesktopUntilDone: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "com.t3tools.t3code", url: "t3code://" },
  }],
  ["cindy", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "com.xd.cindycn", fallbackBundles: ["com.xd.cindy"], url: "cindy://" },
    deepLink: (sid) => `cindy://session/${encodeURIComponent(sid)}`,
  }],
  ["orca", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: false,
    sessionLinkScheme: "obsidian",
    desktopApp: { bundle: "com.stablyai.orca", url: "orca://" },
  }],
  ["muse", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "muse",
    desktopApp: { bundle: "com.meta.endo", url: "hatch://" },
  }],
  ["kimicode", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["acp"],
    acpAutoApprove: true,
    acpDefaultModel: "kimicode-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: false,
    desktopHandoffOnly: false,
    desktopUsesHandoff: true,
    handoffFallback: true,
    backgroundDefault: true,
    desktopHintKind: "paste",
    terminalHandoff: false,
    continueInApp: true,
    continueRequiresAcp: true,
    permissionControl: false,
    archiveDetection: true,
    modelCatalog: true,
    sessionLinkScheme: "kimicode",
    desktopApp: { bundle: "com.kimi.code.desktop", url: "kimi-code://" },
  }],
  ["doubaowork", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "doubaowork",
    desktopApp: { bundle: "com.work.pc.doubao", url: "doubaowork://" },
  }],
  ["gemini", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    acpArgs: ["--acp"],
    acpAutoApprove: true,
    acpDefaultModel: "gemini-default",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: false,
    terminalHandoff: true,
    continueInApp: true,
    backgroundDefault: true,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: true,
    sessionLinkScheme: "gemini",
    cliSessionMode: "app",
    supportsTaskTodo: true,
  }],
  ["chatcut", {
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    desktopHandoffOnly: true,
    desktopUsesHandoff: true,
    terminalHandoff: false,
    continueInApp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    sessionLinkScheme: "chatcut",
    desktopApp: { bundle: "io.chatcut.desktop", url: "chatcut://" },
  }],
]);

export function registerAgentCapability(id, capability = {}) {
  if (!id || typeof id !== "string") throw new Error("Agent id is required");
  const prev = CAPABILITIES.get(id) || {};
  const next = { ...prev, ...capability };
  CAPABILITIES.set(id, next);
  return next;
}

export function unregisterAgentCapability(id) {
  if (!id || typeof id !== "string") return false;
  return CAPABILITIES.delete(id);
}

export function getAgentCapability(id) {
  const base = CAPABILITIES.get(id) || {};
  const meta = AGENTS[id] || {};
  return {
    id,
    delegate: false,
    runnerKind: "handoff",
    acp: false,
    acpArgs: ["acp"],
    acpAutoApprove: false,
    acpDefaultModel: "",
    acpDefaultEffort: "",
    acpModelOptional: true,
    acpEffortOptional: true,
    acpAllowUnknownEffort: true,
    desktopHandoffOnly: !!meta.trackingOnly,
    terminalHandoff: false,
    continueInApp: false,
    continueRequiresAcp: false,
    permissionControl: false,
    archiveDetection: false,
    modelCatalog: false,
    autoOpenDesktopOnDone: false,
    waitDesktopUntilDone: false,
    sessionLinkScheme: meta.deep || id,
    ...base,
  };
}

export function hasAgentCapability(id, cap) {
  return Boolean(getAgentCapability(id)[cap]);
}

export function listAgentsByCapability(cap) {
  const ids = [...new Set([...AGENT_ORDER, ...CAPABILITIES.keys()])];
  return ids.filter((id) => hasAgentCapability(id, cap));
}

export const delegateAgents = () => listAgentsByCapability("delegate");
export const modelCatalogAgents = () => listAgentsByCapability("modelCatalog");
export const AGENT_APPS = Object.fromEntries(
  [...CAPABILITIES.entries()]
    .filter(([, cap]) => cap.desktopApp)
    .map(([id, cap]) => [id, cap.desktopApp]),
);

export const isCodexDesktop = (app) => /desktop|vscode|app|ide|agent_deck/i.test(String(app || "")) && !/exec|cli/i.test(String(app || ""));

export function isCliSession(agent, app) {
  const mode = getAgentCapability(agent).cliSessionMode;
  if (mode === "app") return app === "cli";
  if (mode === "codex") return !isCodexDesktop(app);
  return false;
}

export function sessionDeepLink(agent, sid) {
  if (!sid) return "";
  const cap = getAgentCapability(agent);
  return typeof cap.deepLink === "function" ? cap.deepLink(sid) : "";
}

export function allowedHrefSchemes() {
  const schemes = new Set(["https", "http", "mailto", "obsidian"]);
  for (const [id, meta] of Object.entries(AGENTS)) {
    if (meta?.deep) schemes.add(meta.deep);
    const cap = CAPABILITIES.get(id);
    if (cap?.sessionLinkScheme) schemes.add(cap.sessionLinkScheme);
    const appScheme = cap?.desktopApp?.url?.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//)?.[1];
    if (appScheme) schemes.add(appScheme);
  }
  return [...schemes];
}

export function canAgentReadLocalFiles(id, destination = "") {
  if (!id || destination === "clipboard") return false;
  const cap = getAgentCapability(id);
  if (destination === "terminal") return Boolean(cap.terminalHandoff);
  if (destination === "desktop" && (cap.desktopUsesHandoff || cap.desktopHandoffOnly || cap.handoffFallback)) return false;
  return Boolean(cap.delegate && !cap.desktopHandoffOnly);
}
export function canDelegateDrop(id) {
  const meta = AGENTS[id];
  if (!meta || meta.trackingOnly) return false;
  const cap = getAgentCapability(id);
  return Boolean(cap.delegate || cap.desktopHandoffOnly || cap.terminalHandoff);
}
export const acpAgents = () => listAgentsByCapability("acp");
export const acpAutoApproveAgents = () => listAgentsByCapability("acpAutoApprove");
export const cliHandoffAgents = () => listAgentsByCapability("terminalHandoff");
export const canContinueInApp = (id) => hasAgentCapability(id, "continueInApp");
export function canContinueSession(session, jobs = null, { requireSid = true } = {}) {
  if (!session?.agent || !canContinueInApp(session.agent)) return false;
  const sid = session.sid || session.sessionId || "";
  if (requireSid && !sid) return false;
  const cap = getAgentCapability(session.agent);
  const owned = sid && jobs ? Object.values(jobs).find((j) => j.agent === session.agent && j.sessionId === sid) : null;
  const transport = session.transport || owned?.transport || "";
  if (Array.isArray(cap.continueTransports)) {
    return cap.continueTransports.includes(transport);
  }
  if (cap.continueRequiresAcp) {
    return transport === "acp";
  }
  return true;
}
export const archiveCapableAgents = () => listAgentsByCapability("archiveDetection");
export const permissionCapableAgents = () => listAgentsByCapability("permissionControl");
export function usesDeckSessionLink(id, { transport = "", app = "", line = "" } = {}) {
  const cap = getAgentCapability(id);
  if (AGENTS[id]?.trackingOnly || cap.sessionLinkScheme === "obsidian") return true;
  if (Array.isArray(cap.deckLinkTransports)) {
    if (transport && cap.deckLinkTransports.includes(transport)) return true;
    if (app && cap.deckLinkTransports.includes(app)) return true;
  }
  if (line && cap.deckLinkLineRe?.test(line)) return true;
  return false;
}
