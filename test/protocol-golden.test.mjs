import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  HOST_CAPABILITY_KEYS,
  createHostCapabilities,
  isMarkdownView,
  isVaultFile,
  isVaultFolder,
  vaultConfigDir,
} from "../src/host-bridge.js";
import {
  CLIENT_BRIDGE_SCHEMA_VERSION,
  PLUGIN_API_VERSION,
  CLIENT_BRIDGE_COMMANDS,
  PLUGIN_API_METHODS,
  PLUGIN_API_META_KEYS,
  createClientBridge,
} from "../src/client-bridge.js";
import { contextCore } from "../src/context-core/index.js";
import { extractPluginApiObjectKeys } from "../scripts/lint-arch.mjs";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

test("protocol golden contracts lock plugin.api v1, clientBridge v1, host capabilities, and contextCore", () => {
  const golden = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "test/fixtures/protocol-golden.json"), "utf8"),
  );

  // 1. plugin.api v1
  assert.equal(PLUGIN_API_VERSION, golden.pluginApiV1.version);
  assert.deepEqual([...PLUGIN_API_METHODS].sort(), golden.pluginApiV1.methodsSorted);
  assert.deepEqual([...PLUGIN_API_META_KEYS].sort(), golden.pluginApiV1.metaKeysSorted);

  const mainSource = fs.readFileSync(path.join(ROOT_DIR, "src/main.js"), "utf8");
  const actualApiKeys = extractPluginApiObjectKeys(mainSource).sort();
  const expectedApiKeys = [...PLUGIN_API_METHODS, ...PLUGIN_API_META_KEYS].sort();
  assert.deepEqual(actualApiKeys, expectedApiKeys);

  // 2. clientBridge v1
  assert.equal(CLIENT_BRIDGE_SCHEMA_VERSION, golden.clientBridgeV1.schemaVersion);
  assert.deepEqual([...CLIENT_BRIDGE_COMMANDS].sort(), golden.clientBridgeV1.commandsSorted);

  const fakePlugin = {
    manifest: { version: "1.13.47" },
    vaultPath: "/tmp/test-vault",
    app: { vault: { configDir: ".outline-journal", getName: () => "TestVault" } },
    settings: { dayCutoff: 0, menuBarPinnedSids: [] },
    isLocalTrackingEnabled: () => true,
    buildMenuBarState: () => ({ nowCount: 0, updatedAt: 123456 }),
    liveSessions: () => [],
  };
  const bridge = createClientBridge(fakePlugin, { homeDir: "/tmp/ad-home-test" });
  const stableSnap = bridge.snapshot({ includeLive: false });
  assert.equal(stableSnap.schemaVersion, golden.clientBridgeV1.schemaVersion);
  assert.equal(stableSnap.source, "agent-deck");
  assert.equal(stableSnap.configDir, ".outline-journal");
  assert.equal("updatedAt" in stableSnap, false);
  assert.equal("generatedAt" in stableSnap, false);

  const liveSnap = bridge.snapshot({ includeLive: true });
  assert.equal(typeof liveSnap.generatedAt, "number");

  // 3. Host capabilities & cross-realm guards
  assert.deepEqual([...HOST_CAPABILITY_KEYS].sort(), golden.hostCapabilitiesV1.keysSorted);
  const ojCaps = createHostCapabilities({
    isDesktopHost: true,
    vault: { configDir: ".outline-journal" },
    hostBridge: {
      managesPluginUpdates: true,
      openExternal: async () => true,
      writeClipboard: () => {},
    },
    localTracking: { isEnabled: () => false },
  });
  assert.deepEqual(Object.keys(ojCaps).sort(), golden.hostCapabilitiesV1.keysSorted);
  assert.equal(ojCaps.isDesktopHost, true);
  assert.equal(ojCaps.managesPluginUpdates, true);
  assert.equal(ojCaps.hasOpenExternal, true);
  assert.equal(ojCaps.hasWriteClipboard, true);
  assert.equal(ojCaps.hasPickFolder, false);
  assert.equal(ojCaps.hasLocalTracking, true);
  assert.equal(ojCaps.configDir, ".outline-journal");
  assert.equal(vaultConfigDir({}), ".obsidian");

  class ForeignMarkdownView { getViewType() { return "markdown"; } }
  class ForeignGraphView { getViewType() { return "graph"; } }
  assert.equal(isMarkdownView(new ForeignMarkdownView()), true);
  assert.equal(isMarkdownView({ editor: {}, file: { path: "a.md" } }), true);
  assert.equal(isMarkdownView(new ForeignGraphView()), false);
  assert.equal(isMarkdownView(null), false);

  assert.equal(isVaultFile({ path: "a.md", extension: "md" }), true);
  assert.equal(isVaultFile({ path: "dir", children: [] }), false);
  assert.equal(isVaultFolder({ path: "dir", children: [] }), true);
  assert.equal(isVaultFolder({ path: "a.md", extension: "md" }), false);

  // 4. contextCore contract
  assert.deepEqual([...contextCore.CONFIG_DIRS], golden.contextCoreV1.configDirs);
  assert.equal(contextCore.INDEX_VERSION, golden.contextCoreV1.indexVersion);
  assert.equal(contextCore.FTS_SCHEMA_VERSION, golden.contextCoreV1.ftsSchemaVersion);
  assert.equal(typeof contextCore.loadVaultIndex, "function");
  assert.equal(typeof contextCore.verifyMcpHandshake, "function");
});
