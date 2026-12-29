// Agent Deck — Settings UI and modal for read-only SSH remote host tracking.

import { Notice, Modal } from "obsidian";
import { timeAgo } from "../../constants.js";
import {
  REMOTE_AGENT_SPECS,
  REMOTE_TRACKING_AGENTS,
  normalizeRemoteHostEntry,
  normalizeRemoteHostId,
  parseSshConfigHosts,
  remoteHostSourceSignature,
  suggestRemoteHostId,
  validateSshHost,
} from "../../remote-ssh/config.js";
import { ensureRemoteHostCachePurged, purgeRemoteHostCache } from "../../remote-ssh/cache-paths.js";
import { remoteAgentLabel } from "../../remote-ssh/host-labels.js";
import { testRemoteHostConnection } from "../../remote-ssh/sync.js";
import { t } from "../../i18n.js";
import { createSubDetails } from "./controls.js";

export function formatProbeSummary(res) {
  const counts = res?.counts || {};
  const parts = [];
  for (const spec of REMOTE_AGENT_SPECS) {
    const val = spec.id === "claude"
      ? (counts.claude ?? res?.claudeCount ?? 0)
      : spec.id === "codex"
        ? (counts.codex ?? res?.codexCount ?? 0)
        : spec.id === "opencode"
          ? ((counts.opencode || res?.opencodeExists) ? 1 : 0)
          : (counts[spec.id] || 0);
    if (!val) continue;
    parts.push(spec.id === "opencode" ? `${spec.shortLabel} ${t("已找到")}` : `${spec.shortLabel} ${val}`);
  }
  return parts.length ? parts.join(" · ") : t("暂未发现已有日志");
}

export function winSshHintFor(err, platform = process.platform) {
  if (platform !== "win32") return "";
  if (!/permission denied|publickey|enoent|spawn ssh|not found/i.test(String(err || ""))) return "";
  return t("（Windows 提示：请确认已安装 OpenSSH 客户端，且 ssh-agent 服务已启动并执行过 ssh-add）");
}

export class RemoteHostModal extends Modal {
  constructor(app, existing, list, onSave) {
    super(app);
    this.existing = existing || null;
    this.list = Array.isArray(list) ? list : [];
    this.onSave = onSave;
    this.host = existing?.host || "";
    this.label = existing?.label && existing.label !== existing.host ? existing.label : "";
    this.agents = Array.isArray(existing?.agents) && existing.agents.length
      ? existing.agents.filter((a) => REMOTE_TRACKING_AGENTS.includes(a))
      : [...REMOTE_TRACKING_AGENTS];
    this.claudeDir = existing?.claudeDir || "";
    this.codexHome = existing?.codexHome || "";
    this.opencodeDb = existing?.opencodeDb || "";
    this.hermesHome = existing?.hermesHome || "";
    this.geminiHome = existing?.geminiHome || "";
    this.kimiHome = existing?.kimiHome || "";
    this.syncIntervalSec = Number(existing?.syncIntervalSec) || 60;
  }

  _draftEntry() {
    const id = normalizeRemoteHostId(this.existing?.id) || suggestRemoteHostId(this.host);
    return normalizeRemoteHostEntry({
      id,
      host: this.host,
      label: this.label || this.host,
      enabled: this.existing ? this.existing.enabled !== false : true,
      agents: this.agents,
      claudeDir: this.claudeDir,
      codexHome: this.codexHome,
      opencodeDb: this.opencodeDb,
      hermesHome: this.hermesHome,
      geminiHome: this.geminiHome,
      kimiHome: this.kimiHome,
      syncIntervalSec: this.syncIntervalSec,
    });
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: this.existing ? t("编辑 SSH 服务器") : t("添加 SSH 服务器") });
    contentEl.createDiv({
      cls: "ad-muted",
      text: t("复用本机 ~/.ssh/config 与 ssh-agent，仅只读增量同步远端日志到本地缓存"),
    });

    const form = contentEl.createDiv({ cls: "ad-form" });
    const field = (label, el) => {
      const f = form.createDiv({ cls: "ad-field" });
      f.createDiv({ cls: "ad-field__label", text: label });
      return el(f);
    };

    let hostInput = null;
    let labelInput = null;

    if (!this.existing) {
      const sshHosts = parseSshConfigHosts();
      if (sshHosts.length) {
        field(t("从 ~/.ssh/config 选择（可选）"), (f) => {
          const sel = f.createEl("select", { cls: "ad-select" });
          sel.createEl("option", { value: "", text: t("手动输入…") });
          for (const h of sshHosts) sel.createEl("option", { value: h, text: h });
          sel.onchange = () => {
            if (!sel.value) return;
            this.host = sel.value;
            if (hostInput) hostInput.value = sel.value;
            if (!this.label && labelInput) labelInput.placeholder = sel.value;
          };
        });
      }
    }

    field(t("SSH Host（别名或 user@ip）"), (f) => {
      hostInput = f.createEl("input", {
        cls: "ad-input",
        attr: { value: this.host, placeholder: t("例如 gpu-01 或 dev@10.0.0.8") },
      });
      hostInput.oninput = () => {
        this.host = hostInput.value;
        if (labelInput && !this.label) labelInput.placeholder = this.host.trim() || t("默认同 SSH Host");
      };
    });

    field(t("显示名称（可选）"), (f) => {
      labelInput = f.createEl("input", {
        cls: "ad-input",
        attr: { value: this.label, placeholder: this.host || t("默认同 SSH Host") },
      });
      labelInput.oninput = () => { this.label = labelInput.value; };
    });

    field(t("追踪的远端 CLI"), (f) => {
      const seg = f.createDiv({ cls: "ad-seg ad-seg--many" });
      for (const id of REMOTE_TRACKING_AGENTS) {
        const on = this.agents.includes(id);
        const btn = seg.createEl("button", {
          cls: `ad-seg__btn${on ? " is-on" : ""}`,
          text: remoteAgentLabel(id),
          attr: { type: "button", "aria-pressed": String(on) },
        });
        btn.onclick = () => {
          if (this.agents.includes(id)) this.agents = this.agents.filter((x) => x !== id);
          else this.agents = [...this.agents, id];
          const nextOn = this.agents.includes(id);
          btn.classList.toggle("is-on", nextOn);
          btn.setAttribute("aria-pressed", String(nextOn));
        };
      }
    });

    const adv = form.createEl("details", { cls: "ad-subdetails" });
    adv.createEl("summary", { cls: "ad-subdetails__head", text: t("高级选项（远端路径覆盖与同步间隔）") });
    const advBody = adv.createDiv({ cls: "ad-subdetails__body" });
    const advField = (label, val, placeholder, onChange) => {
      const wrap = advBody.createDiv({ cls: "ad-field" });
      wrap.createDiv({ cls: "ad-field__label", text: label });
      const inp = wrap.createEl("input", { cls: "ad-input", attr: { value: val, placeholder } });
      inp.oninput = () => onChange(inp.value);
    };
    advField(t("Claude 目录覆盖（可选）"), this.claudeDir, "~/.claude/projects", (v) => { this.claudeDir = v; });
    advField(t("Codex HOME 覆盖（可选）"), this.codexHome, "~/.codex", (v) => { this.codexHome = v; });
    advField(t("OpenCode 数据库路径（可选）"), this.opencodeDb, "~/.local/share/opencode/opencode.db", (v) => { this.opencodeDb = v; });
    advField(t("Hermes HOME 覆盖（可选）"), this.hermesHome, "~/.hermes", (v) => { this.hermesHome = v; });
    advField(t("Gemini CLI HOME 覆盖（可选）"), this.geminiHome, "~/.gemini", (v) => { this.geminiHome = v; });
    advField(t("Kimi HOME 覆盖（可选）"), this.kimiHome, "~/.kimi", (v) => { this.kimiHome = v; });
    advField(t("最小同步间隔（秒）"), String(this.syncIntervalSec), "60", (v) => {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) this.syncIntervalSec = n;
    });

    const probeLine = contentEl.createDiv({ cls: "ad-custom-track__diag" });
    const bar = contentEl.createDiv({ cls: "ad-btnrow ad-btnrow--end" });
    const testBtn = bar.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("测试连接"), attr: { type: "button" } });
    testBtn.onclick = async () => {
      const draft = this._draftEntry();
      if (!draft) return new Notice(t("请填写有效的 SSH Host（不能以 - 开头或包含空格/特殊字符）"));
      testBtn.disabled = true;
      probeLine.className = "ad-custom-track__diag";
      probeLine.textContent = t("正在测试 SSH 连接…");
      try {
        const res = await testRemoteHostConnection(draft);
        if (res.ok) {
          probeLine.className = "ad-custom-track__diag is-ok";
          probeLine.textContent = t("连接成功（{ms}ms）· {summary}", {
            ms: res.latencyMs || 0,
            summary: formatProbeSummary(res),
          });
        } else {
          probeLine.className = "ad-custom-track__diag is-missing";
          probeLine.textContent = t("连接失败：{error}", { error: res.error || t("未知错误") }) + winSshHintFor(res.error);
        }
      } finally {
        testBtn.disabled = false;
      }
    };

    const cancel = bar.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();

    const save = bar.createEl("button", { cls: "ad-btn ad-btn--cta", text: this.existing ? t("保存") : t("添加"), attr: { type: "button" } });
    save.onclick = () => {
      if (!validateSshHost(this.host)) {
        return new Notice(t("请填写有效的 SSH Host（不能以 - 开头或包含空格/特殊字符）"));
      }
      if (!this.agents.length) {
        return new Notice(t("请至少选择一个要追踪的远端 CLI"));
      }
      const entry = this._draftEntry();
      if (!entry) return new Notice(t("SSH 服务器配置无效"));
      const canonicalId = (x) => normalizeRemoteHostId(x?.id) || normalizeRemoteHostEntry(x)?.id || String(x?.id || "").trim().toLowerCase();
      if (this.list.some((x) => x !== this.existing && canonicalId(x) === entry.id)) {
        return new Notice(t("已存在同 ID 的 SSH 服务器"));
      }
      if (this.onSave(entry) === false) return;
      this.close();
    };
  }

  onClose() { this.contentEl.empty(); }
}

export function renderRemoteHostsSection(tab, parent, { purgeHostCache = ensureRemoteHostCachePurged } = {}) {
  const p = tab.plugin;
  const s = p.settings;
  const list = (s.remoteHosts ||= []);
  const persist = async () => {
    await p.saveSettings?.();
    tab.display();
    await p.scanNow?.(true);
    p.refreshUI?.();
    if (tab.containerEl?.isConnected) tab.display();
  };
  const opts = {
    cls: "ad-custom-acp",
    count: list.length,
    sub: t("通过本机 ~/.ssh/config 免密增量同步远端 Claude、Codex、OpenCode、Antigravity、Gemini、Hermes、Kimi、DSH 日志（只读追踪）"),
    renderRight: (headActions) => {
      if (list.length) {
        const syncBtn = tab.bigButton(headActions, t("立即同步"), async () => {
          syncBtn.disabled = true;
          syncBtn.textContent = t("同步中…");
          try {
            await p.scanNow?.(true);
            p.refreshUI?.();
            tab.display();
          } finally {
            syncBtn.disabled = false;
          }
        }, "ad-btn--soft ad-btn--compact");
      }
      tab.bigButton(headActions, t("+ 添加 SSH 服务器"), () => new RemoteHostModal(tab.app, null, list, (entry) => {
        list.push(entry);
        if (tab.subOpen) tab.subOpen["remote-hosts"] = true;
        persist();
      }).open(), "ad-btn--soft ad-btn--compact");
    },
  };
  const box = typeof tab.subDetails === "function"
    ? tab.subDetails(parent, "remote-hosts", t("SSH 远端服务器"), false, "", opts)
    : createSubDetails(parent, (tab.subOpen ||= {}), "remote-hosts", t("SSH 远端服务器"), false, null, opts);

  if (!list.length) {
    box.createDiv({ cls: "ad-hint", text: t("尚未添加 SSH 远端服务器；配置后将在后台增量同步远端 CLI 会话日志") });
    return;
  }

  const listEl = box.createDiv({ cls: "ad-custom-acp__list" });
  if (typeof tab.rowNumber === "function") {
    tab.rowNumber(box, t("SSH 远端同步多少天"), t("仅影响 SSH 远端服务器同步的历史天数"), s.fullHistoryDays, 1, 365, (v) => { s.fullHistoryDays = v; p.saveSettings(); p.scanNow(true); });
  }
  for (const entry of list) {
    const item = listEl.createDiv({ cls: "ad-custom-acp__item" });
    const info = item.createDiv({ cls: "ad-custom-acp__info" });
    const top = info.createDiv({ cls: "ad-custom-acp__top" });
    top.createSpan({ cls: "ad-custom-acp__name", text: entry.label || entry.host });
    top.createSpan({ cls: "ad-delegate-pill", text: entry.host });
    for (const ag of entry.agents || REMOTE_TRACKING_AGENTS) {
      top.createSpan({ cls: "ad-delegate-pill", text: remoteAgentLabel(ag) });
    }

    const st = p.usage?.remoteHostStatus?.get?.(entry.id);
    let diagCls = "";
    let statusText = entry.enabled === false ? t("已暂停") : t("等待首次同步");
    if (entry.enabled !== false && st?.status === "ok") {
      diagCls = " is-ok";
      statusText = st.lastSyncAt ? t("已同步 · {ago}", { ago: timeAgo(st.lastSyncAt) }) : t("已同步");
    } else if (entry.enabled !== false && st?.status === "partial") {
      diagCls = " is-missing";
      const syncLabel = st.lastSyncAt ? t("已同步 · {ago}", { ago: timeAgo(st.lastSyncAt) }) : t("已同步");
      statusText = st.lastError ? `${syncLabel} · ${st.lastError}` : syncLabel;
    } else if (entry.enabled !== false && st?.status === "offline") {
      diagCls = " is-missing";
      statusText = t("离线 · {error}", { error: st.lastError || t("连接失败") });
    }
    info.createDiv({ cls: `ad-custom-track__diag${diagCls}`, text: statusText });

    const actions = item.createDiv({ cls: "ad-custom-acp__actions" });
    tab.toggle(actions, entry.enabled !== false, (v) => {
      entry.enabled = v;
      persist();
    });
    const testBtn = tab.bigButton(actions, t("测试"), async () => {
      testBtn.disabled = true;
      try {
        const res = await testRemoteHostConnection(entry);
        new Notice(res.ok
          ? t("{host} 连接成功（{ms}ms）· {summary}", {
            host: entry.label || entry.host,
            ms: res.latencyMs || 0,
            summary: formatProbeSummary(res),
          })
          : t("{host} 连接失败：{error}", { host: entry.label || entry.host, error: res.error || t("未知错误") }) + winSshHintFor(res.error));
      } finally {
        testBtn.disabled = false;
      }
    }, "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("编辑"), () => new RemoteHostModal(tab.app, entry, list, (next) => {
      const prevId = entry.id;
      const sourceChanged = remoteHostSourceSignature(entry) !== remoteHostSourceSignature(next) || prevId !== next.id;
      if (sourceChanged) {
        const idsToPurge = (next.id !== prevId ? [next.id, prevId] : [prevId]).filter((id) => Boolean(normalizeRemoteHostId(id)));
        for (const id of idsToPurge) {
          if (!purgeHostCache(id)) {
            new Notice(t("清除旧远端缓存失败，请重试或手动清理后再保存"));
            return false;
          }
        }
        p.usage?.invalidateRemoteHostCache?.(prevId);
        if (next.id !== prevId) p.usage?.invalidateRemoteHostCache?.(next.id);
        p.usage?.remoteHostStatus?.delete?.(prevId);
        p.usage?.remoteHostStatus?.delete?.(next.id);
      }
      Object.assign(entry, next);
      persist();
      return true;
    }).open(), "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("删除"), () => {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      purgeRemoteHostCache(entry.id);
      p.usage?.invalidateRemoteHostCache?.(entry.id);
      p.usage?.remoteHostStatus?.delete?.(entry.id);
      persist();
    }, "ad-btn--compact ad-btn--ghost");
  }
}
