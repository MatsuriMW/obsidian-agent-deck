// Agent Deck — settings tab: Experimental Features (External MCP / CLI Memory & Search).

import { Notice } from "obsidian";
import { MEMORY_QUERY_ASSET_VERSION, MEMORY_MCP_ASSET_VERSION } from "../constants.js";
import { checkExternalAssets } from "../trace.js";
import { t } from "../i18n.js";
import { writeClipboard } from "../host-bridge.js";

export function renderMemoryMcpCard(tab, body) {
  const p = tab.plugin;
  const s = (p.settings.dream ||= {});
  const mcpCfg = (s.mcp ||= { toolsMode: "all", allowWrite: false, excludeAiLogs: true, agentPrompt: "" });
  if (mcpCfg.toolsMode !== "memory-only" && mcpCfg.toolsMode !== "all") mcpCfg.toolsMode = "all";
  mcpCfg.allowWrite = Boolean(mcpCfg.allowWrite);
  mcpCfg.excludeAiLogs = mcpCfg.excludeAiLogs !== false;
  if (typeof mcpCfg.agentPrompt !== "string") mcpCfg.agentPrompt = "";

  const mcpCard = tab.card(
    body,
    t("外部 Agent 接入（MCP / CLI）"),
    t("让 Claude Code、Codex、Antigravity、OpenCode、DeepSeek Harness、Cursor 等在库外直接检索全库笔记（FTS5）与 Dream 记忆"),
    null,
    { toc: false },
  );
  tab.registerToc(mcpCard, t("工具与隔离"));
  const mcpPaths = p.resolveMcpPaths?.() || {};
  const cfgDir = p.app?.vault?.configDir || "";
  const core = p.contextCore;
  const assetCheck = checkExternalAssets(p.vaultPath, {
    expectedMemoryQueryVersion: MEMORY_QUERY_ASSET_VERSION,
    expectedMemoryMcpVersion: MEMORY_MCP_ASSET_VERSION,
    scriptsDir: mcpPaths.scriptsDir || "",
    configDir: cfgDir,
  });
  const statusText = assetCheck.checked
    ? assetCheck.items.map((it) => `${it.name}: ${it.status === "ok" ? t("已就绪 v{v}", { v: it.expectedVersion }) : it.status === "missing" ? t("未就绪（请重载插件）") : t("版本过期（当前 v{a} / 期望 v{e}）", { a: it.actualVersion, e: it.expectedVersion })}`).join(" ｜ ")
    : t("未检测到 Vault 路径");
  mcpCard.createDiv({ cls: "ad-mcp-assets", text: statusText });

  const defaultMcpPrompt = (mode) => (mode === "memory-only"
    ? t("当涉及我的个人偏好、历史决定、项目踩坑经验或过往记忆时，先调用 agent-deck-memory MCP（memory_search / memory_graph / memory_recent / memory_read）查证再回答。")
    : t("当涉及我的个人偏好、过往记忆或笔记库内容时，先调用 agent-deck-memory MCP 的 memory_search 与 vault_find / vault_outline / vault_read 查证（跳过 AI 自动流水，以用户手写笔记与已沉淀记忆为准），再回答。"));

  let mcpAllowWrite = mcpCfg.allowWrite;
  let renderClients = () => {};
  let renderIndexStats = () => {};
  let handshakeStatus = null;
  let promptTa = null;
  const renderHandshake = () => {
    const status = tab.containerEl?.querySelector?.(".ad-mcp-handshake") || handshakeStatus;
    if (!status) return;
    const saved = tab._memoryMcpHandshake;
    const res = saved?.toolsMode === mcpCfg.toolsMode && saved.allowWrite === mcpCfg.allowWrite ? saved.result : null;
    status.hidden = !res;
    status.setText(!res ? "" : res.ok
      ? t("握手通过：{n} 个工具（{ms}ms）", { n: res.toolsCount, ms: res.latencyMs })
      : t("握手失败：{error}", { error: res.error || "unknown" }));
  };
  const clearHandshake = () => {
    tab._memoryMcpHandshake = null;
    renderHandshake();
  };

  // 显性控制 1：工具暴露范围
  tab.rowSegmented(
    mcpCard,
    t("MCP 工具暴露范围"),
    t("若同时使用 Obsidian 官方 Connector 管全库，可切为仅开放长期记忆"),
    [
      { id: "all", label: t("记忆 + 全库用户笔记") },
      { id: "memory-only", label: t("仅长期记忆 (memory_*)") },
    ],
    mcpCfg.toolsMode,
    (v) => {
      const prevDefault = defaultMcpPrompt(mcpCfg.toolsMode);
      mcpCfg.toolsMode = v;
      p.saveSettings();
      if (promptTa && (!mcpCfg.agentPrompt || promptTa.value.trim() === prevDefault)) {
        promptTa.value = defaultMcpPrompt(v);
        mcpCfg.agentPrompt = "";
        p.saveSettings();
      }
      clearHandshake();
      renderClients();
      new Notice(t("已更新 MCP 工具范围（重开客户端会话后生效）"));
    },
  );

  // 显性控制 2：允许提交候选记忆（持久化 --allow-write）
  tab.rowToggle(
    mcpCard,
    t("允许外部 Agent 提交候选记忆（--allow-write）"),
    t("开启后增加 memory_propose 工具；外部写入仅进 AI 待审列表，绝不改动原笔记"),
    mcpCfg.allowWrite,
    (v) => {
      mcpAllowWrite = Boolean(v);
      mcpCfg.allowWrite = mcpAllowWrite;
      p.saveSettings();
      clearHandshake();
      renderClients();
    },
  );

  // 显性控制 3：搜索隔离策略（AI 日志排除开关 + 统一样式的隐私目录摘要跳转）
  tab.rowToggle(
    mcpCard,
    t("全库检索排除 AI 自动记录"),
    t("默认开启：vault_* 只搜用户手写内容，AI 会话流水经 Dream 沉淀后走 memory_*"),
    mcpCfg.excludeAiLogs,
    (v) => {
      mcpCfg.excludeAiLogs = Boolean(v);
      p.saveSettings();
      if (p.vaultPath) core?.clearVaultIndexCache?.(p.vaultPath);
      renderIndexStats();
    },
  );

  const excludedList = Array.isArray(p.settings?.delegate?.excludedDirs) ? p.settings.delegate.excludedDirs : [];
  const excludedPreview = excludedList.length
    ? (excludedList.length > 3
      ? t("{items} 等 {n} 项", { items: excludedList.slice(0, 3).join("、"), n: excludedList.length })
      : excludedList.join("、"))
    : t("未设额外排除目录");
  tab.row(
    mcpCard,
    t("隐私与目录隔离"),
    t("始终跳过 private: true 笔记 ｜ 排除目录：{dirs}", { dirs: excludedPreview }),
    (rr) => {
      tab.bigButton(rr, t("前往设置"), () => {
        tab.tab = "delegate";
        tab.display();
      }, "ad-btn--compact");
    },
  );

  // 显性控制 4：本地全文索引状态与一键重建
  let rebuildBtn = null;
  const idxRow = tab.row(mcpCard, t("本地全文索引"), " ", (rr) => {
    rebuildBtn = tab.bigButton(rr, t("重建本地索引"), () => {
      if (!p.vaultPath || !core?.loadVaultIndex || !rebuildBtn) return;
      rebuildBtn.disabled = true;
      rebuildBtn.textContent = t("重建中…");
      setTimeout(() => {
        try {
          const t0 = Date.now();
          core.clearVaultIndexCache?.(p.vaultPath);
          const idx = core.loadVaultIndex(p.vaultPath, { forceRebuild: true, persist: true, configDir: cfgDir });
          const ms = Date.now() - t0;
          renderIndexStats();
          new Notice(t("索引重建完成：{n} 篇用户笔记（{ms}ms）", { n: idx.stats?.indexedFiles || 0, ms }));
        } catch (e) {
          new Notice(t("索引重建失败：{error}", { error: e?.message || e }));
        } finally {
          rebuildBtn.disabled = false;
          rebuildBtn.textContent = t("重建本地索引");
        }
      }, 0);
    }, "ad-btn--compact");
  });
  tab.registerToc(idxRow, t("本地全文索引"));
  const idxTextEl = idxRow.querySelector(".ad-row__desc");
  renderIndexStats = () => {
    if (!idxTextEl) return;
    if (!p.vaultPath || !core?.peekVaultIndexStatus) {
      idxTextEl.setText(t("当前环境不支持离线状态检测"));
      return;
    }
    const st = core.peekVaultIndexStatus(p.vaultPath, { configDir: cfgDir });
    const engineLabel = st.ftsEngine === "sqlite-fts5"
      ? "SQLite FTS5"
      : st.ftsEngine === "sqlite-fts5-pending"
        ? t("SQLite FTS5（待建库）")
        : t("JSON 回退");
    if (!st.exists) {
      idxTextEl.setText(t("{engine} · 尚未建立（首次查询自动生成或点右侧重建）", { engine: engineLabel }));
      return;
    }
    idxTextEl.setText(t("{engine} · {indexed} 篇用户笔记 · 跳过 {gen} 个生成文件 · {priv} 篇私密", {
      engine: engineLabel,
      indexed: st.indexedFiles,
      gen: st.generatedCount,
      priv: st.privateCount,
    }));
  };
  renderIndexStats();

  // 显性控制 5：可手动编辑的 Agent 自动触发提示词 + 复制 / 恢复默认
  const promptField = mcpCard.createDiv({ cls: "ad-field ad-mcp-prompt" });
  tab.registerToc(promptField, t("外部 Agent 提示词"));
  promptField.createDiv({ cls: "ad-field__label", text: t("外部 Agent 自动触发提示词（可编辑后复制）") });
  promptField.createDiv({ cls: "ad-field__desc", text: t("粘贴到 ~/.claude/CLAUDE.md、~/.codex/AGENTS.md 或 Cursor / Antigravity 全局规则，让 Agent 主动查记忆") });
  promptTa = promptField.createEl("textarea", { cls: "ad-textarea", attr: { rows: "3" } });
  promptTa.value = mcpCfg.agentPrompt || defaultMcpPrompt(mcpCfg.toolsMode);
  promptTa.onchange = () => {
    const val = promptTa.value;
    mcpCfg.agentPrompt = val.trim() === defaultMcpPrompt(mcpCfg.toolsMode) ? "" : val;
    p.saveSettings();
  };
  const promptBtns = promptField.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(promptBtns, t("复制提示词"), () => {
    const text = promptTa.value.trim() || defaultMcpPrompt(mcpCfg.toolsMode);
    const copied = writeClipboard(text, { app: p.app });
    new Notice(copied ? t("已复制外部 Agent 触发提示词") : t("写入剪贴板失败"));
  }, "ad-btn--soft ad-btn--compact");
  tab.bigButton(promptBtns, t("恢复默认"), () => {
    mcpCfg.agentPrompt = "";
    promptTa.value = defaultMcpPrompt(mcpCfg.toolsMode);
    p.saveSettings();
    new Notice(t("已恢复默认提示词"));
  }, "ad-btn--ghost ad-btn--compact");

  if (p.vaultPath && core?.listMcpClients && core?.installMcpClient && core?.uninstallMcpClient) {
    const mcpScript = mcpPaths.mcpScript || "";
    const clientsWrap = mcpCard.createDiv({ cls: "ad-mcp-clients" });
    tab.registerToc(clientsWrap, t("本机客户端接入"));
    const headRow = clientsWrap.createDiv({ cls: "ad-mcp-clients__head" });
    headRow.createSpan({ cls: "ad-mcp-clients__title", text: t("本机客户端一键接入") });
    const headBtns = headRow.createDiv({ cls: "ad-btnrow ad-mcp-clients__tools" });
    handshakeStatus = clientsWrap.createDiv({ cls: "ad-hint ad-mcp-handshake" });
    renderHandshake();
    const rowsEl = clientsWrap.createDiv({ cls: "ad-mcp-clients__list" });

    const statusTextFor = (c) => {
      if (c.status === "error") return t("配置异常");
      if (c.status === "connected") return c.currentAllowWrite ? t("已接入 · 可提候选") : t("已接入 · 只读");
      if (c.status === "outdated") return t("配置需更新");
      return c.detected ? t("未接入") : t("未检测到");
    };

    renderClients = () => {
      rowsEl.empty();
      const items = core.listMcpClients({ vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir });
      for (const c of items) {
        const row = rowsEl.createDiv({ cls: "ad-mcp-client" });
        const left = row.createDiv({ cls: "ad-mcp-client__info" });
        const top = left.createDiv({ cls: "ad-mcp-client__top" });
        top.createSpan({ cls: "ad-mcp-client__name", text: c.label });
        const badgeCls = c.status === "connected" ? "is-ok" : c.status === "outdated" ? "is-warn" : c.status === "error" ? "is-err" : "";
        top.createSpan({ cls: `ad-mcp-badge ${badgeCls}`.trim(), text: statusTextFor(c) });
        const shortPath = c.displayPath || c.configPath;
        left.createDiv({ cls: "ad-mcp-client__path", text: c.error ? `${shortPath} — ${c.error}` : shortPath, attr: { title: c.configPath } });
        const actions = row.createDiv({ cls: "ad-mcp-client__actions" });
        if (c.status !== "connected" && c.status !== "error") {
          const actionLabel = c.installed ? t("更新配置") : t("一键接入");
          tab.bigButton(actions, actionLabel, () => {
            try {
              const res = core.installMcpClient(c.id, { vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir });
              new Notice(t("{name} 已写入 MCP 配置（{hint}）", { name: res.label, hint: t(res.restartHint) }));
              renderClients();
            } catch (e) {
              new Notice(t("写入 MCP 配置失败：{error}", { error: e?.message || e }));
            }
          }, "ad-btn--soft ad-btn--compact");
        }
        if (c.installed) {
          tab.bigButton(actions, t("断开"), () => {
            try {
              core.uninstallMcpClient(c.id);
              new Notice(t("已从 {name} 移除 MCP 配置", { name: c.label }));
              renderClients();
            } catch (e) {
              new Notice(t("移除 MCP 配置失败：{error}", { error: e?.message || e }));
            }
          }, "ad-btn--ghost ad-btn--compact");
        }
      }
    };

    tab.bigButton(headBtns, t("检测握手"), async () => {
      if (!core.verifyMcpHandshake) return;
      const toolsMode = mcpCfg.toolsMode;
      const allowWrite = mcpAllowWrite;
      const pending = { toolsMode, allowWrite, result: null };
      tab._memoryMcpHandshake = pending;
      renderHandshake();
      let res;
      try {
        await p.saveSettings();
        if (tab._memoryMcpHandshake !== pending) return;
        res = core.verifyMcpHandshake({ mcpScript, vaultPath: p.vaultPath, allowWrite, toolsMode, configDir: cfgDir });
      } catch (error) {
        res = { ok: false, error: error?.message || String(error) };
      }
      if (tab._memoryMcpHandshake !== pending) return;
      pending.result = res;
      renderHandshake();
    }, "ad-btn--compact");
    tab.bigButton(headBtns, t("同步已接入客户端"), () => {
      const outdated = core.listMcpClients({ vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir })
        .filter((c) => c.installed && c.status === "outdated");
      if (!outdated.length) return new Notice(t("已接入客户端均为最新配置"));
      let count = 0;
      for (const c of outdated) {
        try { core.installMcpClient(c.id, { vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir }); count++; } catch { /* reported on row */ }
      }
      new Notice(t("已同步更新 {n} 个客户端 MCP 配置", { n: count }));
      renderClients();
    }, "ad-btn--compact");

    renderClients();
  }

  if (p.vaultPath && core?.listRecallHookClients && core?.installRecallHook && core?.uninstallRecallHook) {
    const queryScript = mcpPaths.mqScript || "";
    const hooksWrap = mcpCard.createDiv({ cls: "ad-mcp-clients ad-recall-hooks" });
    tab.registerToc(hooksWrap, t("自动召回 Hook"));
    const hookHead = hooksWrap.createDiv({ cls: "ad-mcp-clients__head" });
    hookHead.createSpan({ cls: "ad-mcp-clients__title", text: t("DeepSeek Harness 自动召回 Hook（实验性）") });
    hooksWrap.createDiv({
      cls: "ad-field__desc",
      text: t("仅对 DeepSeek Harness（Desktop / ACP）开放实验，其他外部 Agent 已关闭。开启后在每轮开始自动注入常驻画像并静默召回 Top 3 相关记忆。"),
    });
    const hookRowsEl = hooksWrap.createDiv({ cls: "ad-mcp-clients__list" });

    const hookStatusTextFor = (c) => {
      if (c.status === "error") return t("配置异常");
      if (c.status === "connected") return t("Hook 已开启");
      if (c.status === "outdated") return t("Hook 需更新");
      return c.detected ? t("未开启") : t("未检测到");
    };

    const renderHooks = () => {
      hookRowsEl.empty();
      const items = core.listRecallHookClients({ vaultPath: p.vaultPath, queryScript, configDir: cfgDir });
      for (const c of items) {
        const row = hookRowsEl.createDiv({ cls: "ad-mcp-client" });
        const left = row.createDiv({ cls: "ad-mcp-client__info" });
        const top = left.createDiv({ cls: "ad-mcp-client__top" });
        top.createSpan({ cls: "ad-mcp-client__name", text: c.label });
        const badgeCls = c.status === "connected" ? "is-ok" : c.status === "outdated" ? "is-warn" : c.status === "error" ? "is-err" : "";
        top.createSpan({ cls: `ad-mcp-badge ${badgeCls}`.trim(), text: hookStatusTextFor(c) });
        left.createDiv({ cls: "ad-mcp-client__path", text: c.error ? `${c.displayPath} — ${c.error}` : c.displayPath, attr: { title: c.configPath } });
        const actions = row.createDiv({ cls: "ad-mcp-client__actions" });
        if (c.status !== "connected" && c.status !== "error") {
          const actionLabel = c.installed ? t("更新 Hook") : t("开启 Hook");
          tab.bigButton(actions, actionLabel, () => {
            try {
              const res = core.installRecallHook(c.id, { vaultPath: p.vaultPath, queryScript, configDir: cfgDir });
              new Notice(t("{name} 已开启自动召回 Hook（{hint}）", { name: res.label, hint: t(res.restartHint) }));
              renderHooks();
            } catch (e) {
              new Notice(t("开启 Hook 失败：{error}", { error: e?.message || e }));
            }
          }, "ad-btn--soft ad-btn--compact");
        }
        if (c.installed) {
          tab.bigButton(actions, t("关闭 Hook"), () => {
            try {
              core.uninstallRecallHook(c.id);
              new Notice(t("已从 {name} 关闭自动召回 Hook", { name: c.label }));
              renderHooks();
            } catch (e) {
              new Notice(t("关闭 Hook 失败：{error}", { error: e?.message || e }));
            }
          }, "ad-btn--ghost ad-btn--compact");
        }
      }
    };
    renderHooks();
  }

  const mcpMore = tab.subDetails(mcpCard, "mcp-manual", t("手动复制配置与 CLI 命令"));
  const mcpBtns = mcpMore.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(mcpBtns, t("复制 MCP 配置 JSON"), () => p.copyMcpConfig?.("json", { allowWrite: mcpAllowWrite }), "ad-btn--compact");
  tab.bigButton(mcpBtns, t("复制 Claude Code 命令"), () => p.copyMcpConfig?.("claude", { allowWrite: mcpAllowWrite }), "ad-btn--compact");
  tab.bigButton(mcpBtns, t("复制 CLI 查询示例"), () => p.copyMcpConfig?.("cli"), "ad-btn--compact");
  mcpCard.appendChild(mcpMore.parentElement);
  tab.registerToc(mcpMore.parentElement, t("手动复制配置"));
}

export function renderExperimentalTab(tab, body) {
  tab.renderMemoryMcpCard(body);
}
