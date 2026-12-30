import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AGENT_DECK_DESIGN_CONFIG } from "./lint-design/config.mjs";
import { checkCssDesignRules } from "./lint-design/css-rules.mjs";
import { checkFormShellRatchet, checkJsInlineDesignSlop } from "./lint-design/js-inline-rules.mjs";

export { AGENT_DECK_DESIGN_CONFIG } from "./lint-design/config.mjs";
export {
  extractCssDeclarations,
  parseSuppressions,
  stripCssCommentsPreserveLines,
  stripVarFallbacks,
} from "./lint-design/css-parser.mjs";
export {
  checkCssDesignRules,
  checkNoGlobalRootSelectors,
  checkScopedRootSelectors,
} from "./lint-design/css-rules.mjs";
export {
  LEGACY_RAW_SEARCH_INPUT_FILES,
  LEGACY_SELECT_AD_INPUT_FILES,
  checkFormShellRatchet,
  checkJsInlineDesignSlop,
} from "./lint-design/js-inline-rules.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFiles(dir, ext, baseDir = dir, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(abs, ext, baseDir, out);
    } else if (ent.name.endsWith(ext)) {
      const rel = path.relative(baseDir, abs).replace(/\\/g, "/");
      out[rel] = fs.readFileSync(abs, "utf8");
    }
  }
  return out;
}

export function runDesignLint(root = DEFAULT_ROOT, config = AGENT_DECK_DESIGN_CONFIG) {
  const stylesDir = path.join(root, config.cssDir);
  const cssFiles = walkFiles(stylesDir, ".css");
  const cssErrors = checkCssDesignRules(cssFiles, config, { filePrefix: `${config.cssDir}/` });

  const jsDir = path.join(root, config.jsDir || "src");
  const jsFiles = walkFiles(jsDir, ".js");
  const isDefaultRoot = normEntry(root) === normEntry(DEFAULT_ROOT);
  const jsErrors = [
    ...checkJsInlineDesignSlop(jsFiles, config),
    ...checkFormShellRatchet(jsFiles, { checkStale: isDefaultRoot }),
  ];

  const errors = [...cssErrors, ...jsErrors];
  return {
    ok: errors.length === 0,
    cssCount: Object.keys(cssFiles).length,
    jsCount: Object.keys(jsFiles).length,
    errors,
  };
}

const normEntry = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
const isCli = Boolean(process.argv[1] && normEntry(process.argv[1]) === normEntry(fileURLToPath(import.meta.url)));
if (isCli) {
  const rootFlagIdx = process.argv.indexOf("--root");
  const cliRoot = rootFlagIdx !== -1 && process.argv[rootFlagIdx + 1]
    ? path.resolve(process.argv[rootFlagIdx + 1])
    : DEFAULT_ROOT;
  const res = runDesignLint(cliRoot);
  if (!res.ok) {
    console.error(`✗ design lint failed (${res.errors.length} issue(s)):\n- ${res.errors.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`PASS lint-design: ${res.cssCount} CSS + ${res.jsCount} JS files · anti-AI-slop rules clean`);
}
