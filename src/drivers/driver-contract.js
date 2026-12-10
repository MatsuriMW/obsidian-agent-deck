// Vertical AgentDriver contract, reusable factories, and driver registry.
// Keeps zero internal src/ imports so any adapter/layer can depend on it cleanly.

const VALID_KINDS = new Set(["jsonl", "sqlite", "hook"]);
const DRIVER_REGISTRY = new Map();

function assertNonEmptyString(val, label) {
  if (typeof val !== "string" || !val.trim()) {
    throw new TypeError(`AgentDriver contract violation: missing valid ${label}`);
  }
  return val.trim();
}

/**
 * Validates and freezes a vertical agent driver descriptor.
 */
export function defineAgentDriver(spec) {
  if (!spec || typeof spec !== "object") {
    throw new TypeError("AgentDriver spec must be an object");
  }
  const id = assertNonEmptyString(spec.id, "id");
  const kind = assertNonEmptyString(spec.kind, "kind");
  if (!VALID_KINDS.has(kind)) {
    throw new TypeError(`AgentDriver(${id}) unsupported kind: ${kind}`);
  }
  if (!spec.meta || typeof spec.meta !== "object") {
    throw new TypeError(`AgentDriver(${id}) requires meta`);
  }
  assertNonEmptyString(spec.meta.id, `meta.id on ${id}`);
  assertNonEmptyString(spec.meta.name, `meta.name on ${id}`);
  assertNonEmptyString(spec.meta.short, `meta.short on ${id}`);
  if (!spec.capabilities || typeof spec.capabilities !== "object") {
    throw new TypeError(`AgentDriver(${id}) requires capabilities`);
  }
  if (typeof spec.detection?.spec !== "function") {
    throw new TypeError(`AgentDriver(${id}) requires detection.spec(ctx) function`);
  }
  if (!spec.discovery || typeof spec.discovery !== "object") {
    throw new TypeError(`AgentDriver(${id}) requires discovery descriptor`);
  }

  return Object.freeze({
    ...spec,
    id,
    kind,
    meta: Object.freeze({ ...spec.meta }),
    capabilities: Object.freeze({ ...spec.capabilities }),
    ...(spec.acp ? { acp: Object.freeze({ ...spec.acp }) } : {}),
  });
}

/**
 * Factory for file/JSONL-backed session drivers.
 */
export function createJsonlDriver(spec) {
  if (typeof spec?.discovery?.dataDirs !== "function" || typeof spec?.discovery?.discover !== "function") {
    throw new TypeError("createJsonlDriver requires discovery.dataDirs and discovery.discover functions");
  }
  if (typeof spec?.parser?.parseSession !== "function") {
    throw new TypeError("createJsonlDriver requires parser.parseSession function");
  }
  return defineAgentDriver({ ...spec, kind: "jsonl" });
}

/**
 * Factory for local SQLite-backed session drivers.
 */
export function createSqliteDriver(spec) {
  if (
    typeof spec?.sqlite?.dbPaths !== "function"
    || typeof spec?.sqlite?.sessions !== "function"
    || typeof spec?.sqlite?.messages !== "function"
  ) {
    throw new TypeError("createSqliteDriver requires sqlite.dbPaths, sqlite.sessions, and sqlite.messages");
  }
  const discovery = spec.discovery || {
    dataDirs: (opts) => spec.sqlite.dbPaths(opts),
  };
  return defineAgentDriver({ ...spec, kind: "sqlite", discovery });
}

/**
 * Factory for Hook-event-backed desktop IDE drivers.
 */
export function createHookDriver(spec) {
  if (
    typeof spec?.hooks?.eventsDir !== "function"
    || typeof spec?.hooks?.status !== "function"
    || typeof spec?.hooks?.install !== "function"
    || typeof spec?.hooks?.uninstall !== "function"
    || typeof spec?.hooks?.ingestEvent !== "function"
  ) {
    throw new TypeError("createHookDriver requires hooks.eventsDir/status/install/uninstall/ingestEvent");
  }
  const discovery = spec.discovery || {
    dataDirs: (opts = {}) => [spec.hooks.eventsDir(opts.homeDir || "")],
  };
  const stream = spec.stream || {
    roots: (opts = {}) => [spec.hooks.eventsDir(opts.homeDir || "")],
    walkDepth: 5,
  };
  return defineAgentDriver({ ...spec, kind: "hook", discovery, stream });
}

/**
 * Enhances a driver descriptor with normalized ACP delegation metadata without mutating input.
 */
export function createAcpDriver(driver, acpSpec = {}) {
  const acp = Object.freeze({
    enabled: true,
    args: Object.freeze([...(Array.isArray(acpSpec.args) ? acpSpec.args : [])]),
    defaultModel: String(acpSpec.defaultModel || ""),
    autoApprove: Boolean(acpSpec.autoApprove),
    continueInApp: Boolean(acpSpec.continueInApp),
    ...acpSpec,
  });
  return defineAgentDriver({ ...driver, acp });
}

/**
 * Registers a validated vertical driver into the runtime registry.
 */
export function registerDriver(driver) {
  const validated = defineAgentDriver(driver);
  DRIVER_REGISTRY.set(validated.id, validated);
  return validated;
}

/** Internal registry accessor for `src/drivers/index.js`. */
export function driverRegistryMap() {
  return DRIVER_REGISTRY;
}
