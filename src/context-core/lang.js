// Pure-Node language resolver for src/context-core/ (zero Obsidian / Electron / i18n imports).

function normalizeContextLang(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!s || s === "auto") return "";
  return s.startsWith("zh") ? "zh" : "en";
}

/**
 * Resolve active output language for CLI, MCP server, and Recall Hook.
 * Priority: explicit arg -> AGENT_DECK_LANG env -> config.uiLanguage -> config.resolvedUiLanguage -> "zh".
 * @param {{ lang?: string, config?: Record<string, any> | null, env?: Record<string, string | undefined> }} [opts]
 * @returns {"zh" | "en"}
 */
export function resolveContextLang({ lang = "", config = null, env = process.env } = {}) {
  return (
    normalizeContextLang(lang)
    || normalizeContextLang(env?.AGENT_DECK_LANG)
    || normalizeContextLang(config?.uiLanguage)
    || normalizeContextLang(config?.resolvedUiLanguage)
    || "zh"
  );
}

/** @param {string} lang @param {string} zh @param {string} en */
export function cx(lang, zh, en) {
  return lang === "en" ? en : zh;
}
