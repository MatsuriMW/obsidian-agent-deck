// Agent Deck — 版本化配置合并与历史迁移管线（零内部依赖）.
//
// 将历史版本升级（resultMax 扩容、DSH 默认模型种子、默认模型补种、日记目录自动探测、
// 旧 journalAutoCreate 转 journalPolicy、aiPrimary 转 primaryAgents、autoLog/pollSeconds 一次性迁移）
// 从 constants.js 静态配置真源中彻底解耦，保持 L1 配置声明纯粹且可独立单测。

export const LEGACY_DSH_PRESETS = new Set([
  "deepseek-v4-pro",
  "deepseek-v41-flash",
  "deepseek-v4-flash",
  "deepseek-v4-pro-official",
  "",
]);

export function deepMerge(base, extra) {
  if (!extra || typeof extra !== "object") return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (Array.isArray(v)) out[k] = [...v];
    else if (v && typeof v === "object" && base && typeof base[k] === "object" && !Array.isArray(base[k])) out[k] = deepMerge(base[k], v);
    else out[k] = v;
  }
  return out;
}

export function resolveDefaultModelFor(settings, agent, defaults = {}) {
  const del = settings?.delegate?.[agent]?.model;
  if (del !== undefined) return del;
  const legacy = settings?.models?.defaultByAgent?.[agent];
  if (legacy !== undefined) return legacy;
  return defaults.delegate?.[agent]?.model ?? "";
}

/**
 * @param {any} settings
 * @param {any} [raw]
 * @param {{ defaults?: any, agents?: Record<string, any>, modelCatalog?: any[] }} [opts]
 */
export function applyDelegationSettingsMigration(settings, raw = null, { defaults = {}, agents = {}, modelCatalog = [] } = {}) {
  if (!settings || typeof settings !== "object") return settings;
  if (!settings.resultMaxDefault350) {
    if (settings.resultMax === 240) settings.resultMax = defaults.resultMax;
    settings.resultMaxDefault350 = true;
  }
  const d = (settings.delegate ||= {});
  const m = (settings.models ||= {});
  m.enabled = Array.isArray(m.enabled) ? m.enabled : [];
  const customAcpIds = (Array.isArray(settings.customAcpAgents) ? settings.customAcpAgents : [])
    .map((x) => String(x?.id || "").trim().toLowerCase())
    .filter(Boolean);
  const delegateAgents = [...new Set([
    ...Object.keys(defaults.delegate || {}).filter((k) => {
      const entry = defaults.delegate[k];
      return Boolean(entry && typeof entry === "object" && !Array.isArray(entry));
    }),
    ...customAcpIds,
  ])];
  // 只能复制交接的内置 Agent（如 TeleAgent）没有 delegate 配置块，也允许当默认目标；能力校验交给 pickDefaultDelegateTarget。
  const handoffTarget = Object.hasOwn(agents, d.target) && !agents[d.target].trackingOnly;
  if (!delegateAgents.includes(d.target) && !handoffTarget) d.target = "claude";
  for (const agent of delegateAgents) {
    const cfg = (d[agent] ||= {});
    const rawDelModel = raw?.delegate?.[agent]?.model;
    const rawModModel = raw?.models?.defaultByAgent?.[agent];
    const model = rawDelModel !== undefined ? rawDelModel
      : rawModModel !== undefined ? rawModModel
      : cfg.model !== undefined ? cfg.model
      : m.defaultByAgent?.[agent] !== undefined ? m.defaultByAgent[agent]
      : (defaults.delegate?.[agent]?.model ?? "");
    cfg.model = model;
    // Never re-enable a model the user explicitly turned off in models.enabled;
    // only ensure it is enabled on first-time migration or missing enabled list.
    const shouldSeedEnabled = !raw || !Array.isArray(raw?.models?.enabled) || (rawDelModel === undefined && rawModModel !== undefined);
    if (model && shouldSeedEnabled && !m.enabled.includes(model) && raw) m.enabled.push(model);
    const rawDelEffort = raw?.delegate?.[agent]?.effort;
    const rawModEffort = raw?.models?.effortByAgent?.[agent];
    const effort = rawDelEffort || rawModEffort || cfg.effort || m.effortByAgent?.[agent] || defaults.delegate?.[agent]?.effort || "high";
    cfg.effort = effort;
  }
  if (!settings.dshDefaultSeeded) {
    if (Array.isArray(raw?.models?.enabled) && !m.enabled.includes("dsh-default")) {
      m.enabled.push("dsh-default");
    }
    const curDshModel = d.dsh?.model ?? m.defaultByAgent?.dsh ?? "";
    if (LEGACY_DSH_PRESETS.has(curDshModel)) {
      d.dsh ||= {};
      d.dsh.model = "dsh-default";
    }
    settings.dshDefaultSeeded = true;
  }
  delete m.defaultByAgent;
  delete m.effortByAgent;
  if (Array.isArray(raw?.models?.enabled)) {
    const nonDshDefaults = modelCatalog
      .map((x) => x.id)
      .filter((id) => id.endsWith("-default") && id !== "dsh-default");
    const seeded = new Set(Array.isArray(settings.seededDefaultModels) ? settings.seededDefaultModels : []);
    let seededChanged = !Array.isArray(settings.seededDefaultModels);
    for (const defId of nonDshDefaults) {
      if (seeded.has(defId)) continue;
      if (!m.enabled.includes(defId)) m.enabled.push(defId);
      seeded.add(defId);
      seededChanged = true;
    }
    if (seededChanged) settings.seededDefaultModels = [...seeded];
  }
  return settings;
}

export function runSettingsMigrations(rawData = null, schema = {}) {
  const { storeVersion = 2, defaults = {} } = schema;
  const raw = rawData && typeof rawData === "object" ? rawData : {};
  const settings = applyDelegationSettingsMigration(deepMerge(defaults, raw), raw, schema);
  const upgradeVersion = !Number.isFinite(settings.version) || settings.version < storeVersion;
  if (upgradeVersion) settings.version = storeVersion;
  let needsSave = Boolean(rawData && (!rawData.dshDefaultSeeded || upgradeVersion));
  // 日记目录改成留空自动检测：以前存下的默认值「日记」当作没设过（只迁一次）
  if (!settings.journalFolderAuto) {
    if (settings.journalFolder === "日记") settings.journalFolder = "";
    settings.journalFolderAuto = true;
  }
  const rawPolicy = raw.journalPolicy && typeof raw.journalPolicy === "object" ? raw.journalPolicy : {};
  if (raw.journalAutoCreate === false && rawPolicy.mode !== "auto" && rawPolicy.mode !== "manual") {
    settings.journalPolicy = { ...(settings.journalPolicy || {}), mode: "manual" };
  }
  delete settings.journalAutoCreate;
  const hasSavedPrimaries = Array.isArray(raw.primaryAgents);
  settings.primaryAgentsInitialized = raw.primaryAgentsInitialized ?? !!(hasSavedPrimaries || raw.aiPrimary);
  if (!settings.primaryAgentsInitialized) settings.primaryAgents = [];
  else if (!hasSavedPrimaries && raw.aiPrimary) settings.primaryAgents = [raw.aiPrimary];
  else if (!Array.isArray(settings.primaryAgents)) settings.primaryAgents = ["claude"];
  settings.jobs = settings.jobs && typeof settings.jobs === "object" && !Array.isArray(settings.jobs) ? settings.jobs : {};
  // 自动会话记录改为默认打开、扫描间隔改为 30 秒：老库也迁一次，之后再手动改就尊重用户的
  if (!settings.defaultsMigratedAutoLog) {
    settings.autoLog = true;
    settings.pollSeconds = 30;
    settings.defaultsMigratedAutoLog = true;
    needsSave = true;
  }
  return { settings, needsSave };
}

export function createSettingsMigrator(schema) {
  return {
    deepMerge,
    defaultModelFor: (settings, agent) => resolveDefaultModelFor(settings, agent, schema.defaults),
    syncDelegationSettings: (settings, raw = null) => applyDelegationSettingsMigration(settings, raw, schema),
    normalizeLoadedSettings: (rawData = null) => runSettingsMigrations(rawData, schema),
  };
}
