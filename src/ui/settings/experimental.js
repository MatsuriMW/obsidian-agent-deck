// Agent Deck — settings tab: Experimental Features (External MCP / CLI Memory & Search).

import { Notice } from "obsidian";
import { MEMORY_QUERY_ASSET_VERSION, MEMORY_MCP_ASSET_VERSION } from "../../constants.js";
import { summarizeMcpTelemetry } from "../../context-core/mcp-telemetry.js";
import { checkExternalAssets } from "../../plugin/trace.js";
import { t } from "../../i18n.js";
import { writeClipboard } from "../../host/host-bridge.js";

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
    ? t("开工或涉及个人偏好、历史决定、项目踩坑经验时，先调用 agent-deck-memory MCP 的 context_brief（1 轮拉齐画像/术语/主题），需要细节再用 memory_search / memory_inspect 查证。")
    : t("开工或接力任务时先调用 1 次 agent-deck-memory MCP 的 context_brief（传 cwd 或 task_ref）；细查记忆用 memory_search / memory_inspect；查手写笔记用 vault_find / vault_read(mode=\"outline\"|\"read\") / vault_related；收尾时用 task_checkpoint 留存约束与进度。"));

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

  // 显性控制 2：允许提交候选记忆与检查点（持久化 --allow-write）
  tab.rowToggle(
    mcpCard,
    t("允许外部 Agent 提交候选记忆（--allow-write）"),
    t("开启后增加 memory_propose 与 task_checkpoint 工具；外部写入仅进待审列表（status: proposed），绝不改动原笔记"),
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
        tab.subOpen["rules-more"] = true;
        tab._scrollToExcludedDirs = true;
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

  const telSummary = summarizeMcpTelemetry({ days: 7 });
  const telPct = `${(telSummary.zeroHitRate * 100).toFixed(1)}%`;
  const telTop = telSummary.topHitIds.length
    ? t(" ｜ Top 命中：{ids}", { ids: telSummary.topHitIds.slice(0, 3).map((x) => `${x.id}(${x.count})`).join("、") })
    : "";
  const telDesc = telSummary.totalCalls > 0
    ? t("调用 {n} 次 ｜ 零召回率 {rate} ｜ 平均输出 {chars} 字{top}", {
      n: telSummary.totalCalls,
      rate: telPct,
      chars: telSummary.avgOutputChars,
      top: telTop,
    })
    : t("暂无调用记录（仅记录脱敏计数与延迟，不落原始查询明文）");
  tab.row(mcpCard, t("近 7 天 MCP / Hook 遥测"), telDesc, () => {});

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

  function renderIntegrationClientList(rowsEl, items, { statusText, installLabel, install, installOk, installErr, uninstallLabel, uninstall, uninstallOk, uninstallErr, onReload }) {
    const run = (c, fn, okMsg, errMsg) => {
      try {
        const res = fn(c);
        new Notice(okMsg(res, c));
        onReload();
      } catch (e) {
        new Notice(errMsg(e?.message || e, c));
      }
    };
    rowsEl.empty();
    for (const c of items) {
      const row = rowsEl.createDiv({ cls: "ad-mcp-client" });
      const left = row.createDiv({ cls: "ad-mcp-client__info" });
      const top = left.createDiv({ cls: "ad-mcp-client__top" });
      top.createSpan({ cls: "ad-mcp-client__name", text: c.label });
      const badgeCls = c.status === "connected" ? "is-ok" : c.status === "outdated" ? "is-warn" : c.status === "error" ? "is-err" : "";
      top.createSpan({ cls: `ad-mcp-badge ${badgeCls}`.trim(), text: statusText(c) });
      const shortPath = c.displayPath || c.configPath;
      left.createDiv({ cls: "ad-mcp-client__path", text: c.error ? `${shortPath} — ${c.error}` : shortPath, attr: { title: c.configPath } });
      const actions = row.createDiv({ cls: "ad-mcp-client__actions" });
      if (c.status !== "connected" && c.status !== "error") {
        tab.bigButton(actions, installLabel(c), () => run(c, install, installOk, installErr), "ad-btn--soft ad-btn--compact");
      }
      if (c.installed) {
        tab.bigButton(actions, uninstallLabel, () => run(c, uninstall, uninstallOk, uninstallErr), "ad-btn--ghost ad-btn--compact");
      }
    }
  }

  if (p.vaultPath && core?.listMcpClients && core?.installMcpClient && core?.uninstallMcpClient) {
    const mcpScript = mcpPaths.mcpScript || "";
    const clientsBody = tab.subDetails(mcpCard, "mcp-clients", t("本机客户端一键接入"), false, t("本机客户端接入"), {
      cls: "ad-mcp-clients",
      count: "",
      renderRight: (headBtns, _sum, detailsEl) => {
        tab.bigButton(headBtns, t("检测握手"), async () => {
          if (!core.verifyMcpHandshake) return;
          detailsEl.open = true;
          tab.subOpen["mcp-clients"] = true;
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
      },
    });
    handshakeStatus = clientsBody.createDiv({ cls: "ad-hint ad-mcp-handshake" });
    renderHandshake();
    const rowsEl = clientsBody.createDiv({ cls: "ad-mcp-clients__list" });

    const statusTextFor = (c) => {
      if (c.status === "error") return t("配置异常");
      if (c.status === "connected") return c.currentAllowWrite ? t("已接入 · 可提候选") : t("已接入 · 只读");
      if (c.status === "outdated") return t("配置需更新");
      return c.detected ? t("未接入") : t("未检测到");
    };

    renderClients = () => {
      const items = core.listMcpClients({ vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir });
      if (clientsBody._countEl) {
        const connected = items.filter((c) => c.status === "connected").length;
        clientsBody._countEl.textContent = items.length ? t("已接入 {n} / {total}", { n: connected, total: items.length }) : "0";
      }
      renderIntegrationClientList(
        rowsEl,
        items,
        {
          statusText: statusTextFor,
          installLabel: (c) => (c.installed ? t("更新配置") : t("一键接入")),
          install: (c) => core.installMcpClient(c.id, { vaultPath: p.vaultPath, mcpScript, allowWrite: mcpAllowWrite, configDir: cfgDir }),
          installOk: (res) => t("{name} 已写入 MCP 配置（{hint}）", { name: res.label, hint: t(res.restartHint) }),
          installErr: (error) => t("写入 MCP 配置失败：{error}", { error }),
          uninstallLabel: t("断开"),
          uninstall: (c) => core.uninstallMcpClient(c.id),
          uninstallOk: (_res, c) => t("已从 {name} 移除 MCP 配置", { name: c.label }),
          uninstallErr: (error) => t("移除 MCP 配置失败：{error}", { error }),
          onReload: () => renderClients(),
        },
      );
    };

    renderClients();
  }

  if (p.vaultPath && core?.listRecallHookClients && core?.installRecallHook && core?.uninstallRecallHook) {
    const queryScript = mcpPaths.mqScript || "";
    const hooksBody = tab.subDetails(mcpCard, "recall-hooks", t("自动召回 Hook（DeepSeek Harness & Claude Code）"), false, t("自动召回 Hook"), {
      cls: "ad-mcp-clients ad-recall-hooks",
      count: "",
    });
    hooksBody.createDiv({
      cls: "ad-field__desc",
      text: t("支持 DeepSeek Harness（Desktop / ACP）与 Claude Code（SessionStart / UserPromptSubmit）。开启后在会话开工自动注入常驻画像并静默召回 Top 3 相关记忆。"),
    });
    const hookRowsEl = hooksBody.createDiv({ cls: "ad-mcp-clients__list" });

    const hookStatusTextFor = (c) => {
      if (c.status === "error") return t("配置异常");
      if (c.status === "connected") return t("Hook 已开启");
      if (c.status === "outdated") return t("Hook 需更新");
      return c.detected ? t("未开启") : t("未检测到");
    };

    const renderHooks = () => {
      const items = core.listRecallHookClients({ vaultPath: p.vaultPath, queryScript, configDir: cfgDir });
      if (hooksBody._countEl) {
        const connected = items.filter((c) => c.status === "connected").length;
        hooksBody._countEl.textContent = items.length ? t("已开启 {n} / {total}", { n: connected, total: items.length }) : "0";
      }
      renderIntegrationClientList(
        hookRowsEl,
        items,
        {
          statusText: hookStatusTextFor,
          installLabel: (c) => (c.installed ? t("更新 Hook") : t("开启 Hook")),
          install: (c) => core.installRecallHook(c.id, { vaultPath: p.vaultPath, queryScript, configDir: cfgDir }),
          installOk: (res) => t("{name} 已开启自动召回 Hook（{hint}）", { name: res.label, hint: t(res.restartHint) }),
          installErr: (error) => t("开启 Hook 失败：{error}", { error }),
          uninstallLabel: t("关闭 Hook"),
          uninstall: (c) => core.uninstallRecallHook(c.id),
          uninstallOk: (_res, c) => t("已从 {name} 关闭自动召回 Hook", { name: c.label }),
          uninstallErr: (error) => t("关闭 Hook 失败：{error}", { error }),
          onReload: () => renderHooks(),
        },
      );
    };
    renderHooks();
  }

  const mcpMore = tab.subDetails(mcpCard, "mcp-manual", t("手动复制配置与 CLI 命令"), false, t("手动复制配置"));
  const mcpBtns = mcpMore.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(mcpBtns, t("复制 MCP 配置 JSON"), () => p.copyMcpConfig?.("json", { allowWrite: mcpAllowWrite }), "ad-btn--compact");
  tab.bigButton(mcpBtns, t("复制 Claude Code 命令"), () => p.copyMcpConfig?.("claude", { allowWrite: mcpAllowWrite }), "ad-btn--compact");
  tab.bigButton(mcpBtns, t("复制 CLI 查询示例"), () => p.copyMcpConfig?.("cli"), "ad-btn--compact");
}

export function renderExperimentalTab(tab, body) {
  tab.renderMemoryMcpCard(body);
}
