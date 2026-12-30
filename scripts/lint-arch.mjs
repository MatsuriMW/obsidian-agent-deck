import fs from "node:fs";

import path from "node:path";

import { fileURLToPath, pathToFileURL } from "node:url";

import { runDesignLint } from "./lint-design.mjs";

import { DEFAULT_ROOT } from "./lint-arch/ast-primitives.mjs";

import {

  buildImportGraph,

  checkLayerBoundaries,

  checkUiSublayerBoundaries,

  findImportCycles,

} from "./lint-arch/path-and-import-graph.mjs";

import {

  checkExportedFunctionCap,

  checkFileSizes,

  checkGenericFilenameRatchet,

  checkRootFlatnessRatchet,

  collectFileSizeWarnings,

} from "./lint-arch/filename-and-size-ratchets.mjs";

import { checkCssViewOwnership, checkStyleEntry } from "./lint-arch/style-ownership-checks.mjs";

import {

  checkAgentSubprocessBoundary,

  checkDataPathBoundary,

  checkDirectiveComments,

  checkGrammarMarkerBoundary,

  checkLocalConfigKeysSync,

  checkMemoryIdSingleSource,

  checkNoModuleLevelI18n,

  checkNoRegexLookbehind,

  checkNoUtcDateParseYmd,

  checkOpenSourceHygiene,

  checkPlatformPathPrimitives,

  checkSafeTokenCoercion,

  checkSessionTitleBoundary,

  checkSubprocessWindowsHide,

  checkViewTypeSingleSource,

} from "./lint-arch/boundary-checks.mjs";

import { checkTestHygiene, checkTestRegistry } from "./lint-arch/test-hygiene-checks.mjs";

import {

  checkAssetHygiene,

  checkDocBloat,

  checkFeatureMap,

  checkHostAndProtocolContracts,

  checkLockfileIntegrity,

  checkSpecAndVersionSync,

  checkWikiHygiene,

  walkJsFiles,

} from "./lint-arch/docs-and-contract-checks.mjs";

export {

  isL0LeafRel,

  DRIVER_PUBLIC_ENTRYPOINTS,

  LEGACY_DOMAIN_TO_UI_IMPORTS,

  UI_SUBLAYER_ALLOW,

  uiSublayerOfRel,

  parseStaticImports,

  resolveRelImport,

  buildImportGraph,

  findImportCycles,

  checkLayerBoundaries,

  checkUiSublayerBoundaries,

} from "./lint-arch/path-and-import-graph.mjs";

export {

  SEMANTIC_DIR_HINTS,

  ALLOWED_ROOT_FOUNDATION_FILES,

  LEGACY_ROOT_JS_FILES,

  LEGACY_GENERIC_FILES,

  LEGACY_HIGH_EXPORT_FILES,

  FILE_SIZE_CAPS,

  checkGenericFilenameRatchet,

  checkExportedFunctionCap,

  checkRootFlatnessRatchet,

  checkFileSizes,

  collectFileSizeWarnings,

} from "./lint-arch/filename-and-size-ratchets.mjs";

export {

  CSS_SHARED_BASE_FILES,

  CSS_HOST_ROOT_CLASSES,

  CSS_DOCUMENT_STATE_CLASSES,

  CSS_VIEW_SURFACES,

  checkStyleEntry,

  extractCssSelectorClasses,

  checkCssViewOwnership,

} from "./lint-arch/style-ownership-checks.mjs";

export {

  checkDirectiveComments,

  checkDataPathBoundary,

  checkGrammarMarkerBoundary,

  checkSessionTitleBoundary,

  checkSubprocessWindowsHide,

  checkAgentSubprocessBoundary,

  checkPlatformPathPrimitives,

  checkSafeTokenCoercion,

  checkNoUtcDateParseYmd,

  hasRegexLookbehind,

  checkNoRegexLookbehind,

  checkMemoryIdSingleSource,

  checkLocalConfigKeysSync,

  checkNoModuleLevelI18n,

  checkOpenSourceHygiene,

  checkViewTypeSingleSource,

} from "./lint-arch/boundary-checks.mjs";

export { checkTestRegistry, checkTestHygiene } from "./lint-arch/test-hygiene-checks.mjs";

export {

  ASSET_MAX_BYTES,

  LEGACY_LARGE_ASSETS,

  LEGACY_SHOWCASE_ASSETS,

  DOC_SIZE_CAPS,

  DOC_MAX_PROSE_LINE_CHARS,

  extractPluginApiObjectKeys,

  extractClientCommandNames,

  checkHostAndProtocolContracts,

  checkSpecAndVersionSync,

  checkAssetHygiene,

  checkDocBloat,

  checkWikiHygiene,

  checkFeatureMap,

  checkLockfileIntegrity,

} from "./lint-arch/docs-and-contract-checks.mjs";

function walkFilesByExt(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFilesByExt(abs, ext, out);
    else if (ent.name.endsWith(ext)) out.push(abs);
  }
  return out.sort();
}

function walkAllSrcFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAllSrcFiles(abs, out);
    else if (/\.(?:js|css|swift|c|h|md)$/.test(ent.name)) out.push(abs);
  }
  return out.sort();
}

function walkTestMjsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTestMjsFiles(abs, out);
    else if (ent.name.endsWith(".mjs")) out.push(abs);
  }
  return out.sort();
}

export async function runArchLint(root = DEFAULT_ROOT) {
  const srcDir = path.join(root, "src");
  const absJs = walkJsFiles(srcDir);
  const absAllSrc = walkAllSrcFiles(srcDir);
  const filesByRel = {};
  for (const abs of absJs) {
    const rel = path.relative(srcDir, abs).replace(/\\/g, "/");
    filesByRel[rel] = fs.readFileSync(abs, "utf8");
  }
  const allSrcRels = absAllSrc.map((abs) => path.relative(srcDir, abs).replace(/\\/g, "/"));

  const graph = buildImportGraph(filesByRel);
  const errors = [];

  for (const cyc of findImportCycles(graph)) {
    errors.push(`Circular import detected: ${cyc.map((c) => `src/${c}`).join(" -> ")}`);
  }
  errors.push(...checkLayerBoundaries(graph, { checkDomainUiStale: true }));
  errors.push(...checkUiSublayerBoundaries(graph));
  errors.push(...checkDataPathBoundary(filesByRel));
  errors.push(...checkGrammarMarkerBoundary(filesByRel));
  errors.push(...checkSessionTitleBoundary(filesByRel));
  errors.push(...checkFileSizes(filesByRel));
  const warnings = collectFileSizeWarnings(filesByRel);
  const stylesDir = path.join(srcDir, "styles");
  const cssFilesByRel = {};
  for (const abs of walkFilesByExt(stylesDir, ".css")) {
    const rel = path.relative(stylesDir, abs).replace(/\\/g, "/");
    if (rel !== "index.css") cssFilesByRel[rel] = fs.readFileSync(abs, "utf8");
  }
  errors.push(...checkStyleEntry(fs.readFileSync(path.join(stylesDir, "index.css"), "utf8"), cssFilesByRel));
  errors.push(...checkCssViewOwnership(cssFilesByRel, filesByRel, { enforceRegistryExistence: true }));
  errors.push(...checkSubprocessWindowsHide(filesByRel));
  errors.push(...checkAgentSubprocessBoundary(filesByRel));
  errors.push(...checkPlatformPathPrimitives(filesByRel));
  errors.push(...checkSafeTokenCoercion(filesByRel));
  errors.push(...checkNoUtcDateParseYmd(filesByRel));
  errors.push(...checkLocalConfigKeysSync(filesByRel));
  errors.push(...checkNoRegexLookbehind(filesByRel));
  errors.push(...checkDirectiveComments(filesByRel));
  errors.push(...checkRootFlatnessRatchet(Object.keys(filesByRel)));
  errors.push(...checkGenericFilenameRatchet(filesByRel));
  errors.push(...checkExportedFunctionCap(filesByRel));
  errors.push(...checkOpenSourceHygiene(filesByRel));
  errors.push(...checkAssetHygiene(root));
  errors.push(...checkDocBloat(root));
  errors.push(...checkWikiHygiene(root));
  errors.push(...checkFeatureMap(root));
  errors.push(...checkLockfileIntegrity(root));
  errors.push(...checkMemoryIdSingleSource(filesByRel));
  errors.push(...checkNoModuleLevelI18n(filesByRel));
  errors.push(...checkViewTypeSingleSource(filesByRel));
  errors.push(...runDesignLint(root).errors);

  const [
    constMod, hostBridgeMod, clientBridgeMod, cacheMod, storeMod,
    harnessDetectMod, vaultIndexMod, ftsMod, localStateDbMod, remoteSshConfigMod,
    historyScopeMod, cursorSessionsMod, traeSessionsMod,
  ] = await Promise.all([
    import(pathToFileURL(path.join(srcDir, "constants.js")).href),
    import(pathToFileURL(path.join(srcDir, "host/host-bridge.js")).href),
    import(pathToFileURL(path.join(srcDir, "plugin/client-bridge.js")).href),
    import(pathToFileURL(path.join(srcDir, "tracking/usage-cache.js")).href),
    import(pathToFileURL(path.join(srcDir, "tracking/usage-store.js")).href),
    import(pathToFileURL(path.join(srcDir, "delegation/harness-detect.js")).href),
    import(pathToFileURL(path.join(srcDir, "context-core/vault-index.js")).href),
    import(pathToFileURL(path.join(srcDir, "context-core/fts-index.js")).href),
    import(pathToFileURL(path.join(srcDir, "tracking/local-state-db.js")).href),
    import(pathToFileURL(path.join(srcDir, "remote-ssh/config.js")).href),
    import(pathToFileURL(path.join(srcDir, "tracking/history-scope.js")).href),
    import(pathToFileURL(path.join(srcDir, "adapters/cursor-sessions.js")).href),
    import(pathToFileURL(path.join(srcDir, "adapters/trae-sessions.js")).href),
  ]);

  errors.push(...checkHostAndProtocolContracts({
    mainSource: filesByRel["main.js"],
    clientBridgeSource: filesByRel["plugin/client-bridge.js"],
    pluginApiMethods: clientBridgeMod.PLUGIN_API_METHODS,
    pluginApiMetaKeys: clientBridgeMod.PLUGIN_API_META_KEYS,
    clientBridgeCommands: clientBridgeMod.CLIENT_BRIDGE_COMMANDS,
    hostCapabilityKeys: hostBridgeMod.HOST_CAPABILITY_KEYS,
    createHostCapabilities: hostBridgeMod.createHostCapabilities,
  }));

  const testDir = path.join(root, "test");
  const runnerPath = path.join(root, "scripts/run-tests.mjs");
  if (fs.existsSync(testDir) && fs.existsSync(runnerPath)) {
    const testFiles = fs.readdirSync(testDir).filter((f) => f.endsWith(".test.mjs"));
    errors.push(...checkTestRegistry(testFiles, fs.readFileSync(runnerPath, "utf8")));
  }
  if (fs.existsSync(testDir)) {
    const testFilesByRel = {};
    for (const abs of walkTestMjsFiles(testDir)) {
      const rel = path.relative(testDir, abs).replace(/\\/g, "/");
      testFilesByRel[rel] = fs.readFileSync(abs, "utf8");
    }
    errors.push(...checkTestHygiene(testFilesByRel));
  }

  errors.push(...checkSpecAndVersionSync(root, allSrcRels, {
    STORE_VERSION: constMod.STORE_VERSION,
    MEMORY_QUERY_ASSET_VERSION: constMod.MEMORY_QUERY_ASSET_VERSION,
    MEMORY_MCP_ASSET_VERSION: constMod.MEMORY_MCP_ASSET_VERSION,
    HARNESS_DETECTION_VERSION: harnessDetectMod.HARNESS_DETECTION_VERSION,
    SUMMARY_VERSION: storeMod.SUMMARY_VERSION,
    USAGE_CACHE_VERSION: cacheMod.USAGE_CACHE_VERSION,
    LOCAL_STATE_DB_VERSION: localStateDbMod.LOCAL_STATE_DB_VERSION,
    INDEX_VERSION: vaultIndexMod.INDEX_VERSION,
    FTS_SCHEMA_VERSION: ftsMod.FTS_SCHEMA_VERSION,
    PLUGIN_API_VERSION: clientBridgeMod.PLUGIN_API_VERSION,
    CLIENT_BRIDGE_SCHEMA_VERSION: clientBridgeMod.CLIENT_BRIDGE_SCHEMA_VERSION,
    REMOTE_MANIFEST_VERSION: remoteSshConfigMod.REMOTE_MANIFEST_VERSION,
    REMOTE_SSH_PROTOCOL_VERSION: remoteSshConfigMod.REMOTE_SSH_PROTOCOL_VERSION,
    HISTORY_SCOPE_VERSION: historyScopeMod.HISTORY_SCOPE_VERSION,
    CURSOR_HOOK_VERSION: cursorSessionsMod.CURSOR_HOOK_VERSION,
    TRAE_HOOK_VERSION: traeSessionsMod.TRAE_HOOK_VERSION,
  }));

  return {
    ok: errors.length === 0,
    fileCount: absAllSrc.length,
    jsCount: absJs.length,
    errors,
    warnings,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  runArchLint()
    .then((res) => {
      for (const w of res.warnings || []) {
        console.warn(`WARN: ${w}`);
      }
      if (!res.ok) {
        console.error(`✗ arch lint failed (${res.errors.length} issue(s)):\n- ${res.errors.join("\n- ")}`);
        process.exit(1);
      }
      console.log(`PASS lint-arch: ${res.fileCount} src/ files (${res.jsCount} JS) · 0 cycles · layer/protocol/host/version/spec/assets/wiki/tests/design synced`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
