// Persist the first turn through App Server, release it, then continue in Desktop.
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { createInterface } from "readline";
import { t } from "../i18n.js";
import { isScratchCwd } from "../host/session-paths.js";
import { projectNameForFolder, sameFolder } from "../projects/folders.js";
import { sandboxFor } from "../constants.js";
import { redactSecrets, spawnCli, killChildProcess } from "../security.js";
import { cleanEnv, expandedPathEntries, findInPathDirs } from "../delegation/cli-env.js";
import { osLocalAppDataDir, stripWinLongPrefix } from "../infra/platform.js";

const taskHash = (text) => createHash("sha1").update(String(text)).digest("hex");

export function codexDesktopBinary(configured, { platform = process.platform, env = process.env } = {}) {
  if (configured) return stripWinLongPrefix(configured);
  const bundled = platform === "win32"
    ? [
        path.join(osLocalAppDataDir({ platform: "win32", env }), "Programs", "Codex", "resources", "codex.exe"),
        path.join(osLocalAppDataDir({ platform: "win32", env }), "Programs", "OpenAI Codex", "resources", "codex.exe"),
      ]
    : ["/Applications/Codex.app/Contents/Resources/codex", "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"];
  const hit = bundled.find((p) => fs.existsSync(p));
  if (hit) return hit;
  return findInPathDirs("codex", expandedPathEntries(), { platform, env }) || (platform === "win32" ? "codex.exe" : "codex");
}

export class CodexDesktopRunner {
  constructor(delegator, job, openDesktop) {
    this.d = delegator; this.job = job; this.openDesktop = openDesktop;
    this.cancelOnUnload = true;
    this.messages = new Map();
    this.pending = new Map(); this.nextId = 0; this.finished = false;
    this.threadId = ""; this.turnStarted = false;
    this.nameSet = false; this._naming = null; this.finishing = false;
  }
  send(message) { this.child.stdin.write(JSON.stringify(message) + "\n"); }
  request(method, params, timeoutMs = 30000) {
    if (this.finished) return Promise.reject(new Error(t("Codex 连接已关闭")));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(t("Codex {method} 连接超时", { method }))); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  async ensureThreadName(threadId, timeoutMs = 5000) {
    const name = String(this.job.name || "").trim();
    if (this.isFollowUp || this.nameSet || !threadId || !name || this.finished || !this.child) return false;
    if (this._naming) return this._naming;
    this._naming = (async () => {
      try {
        await this.request("thread/name/set", { threadId, name }, timeoutMs);
        this.nameSet = true;
        return true;
      } catch {
        return false;
      } finally {
        this._naming = null;
      }
    })();
    return this._naming;
  }
  async start({ prompt, sessionId = "", cwd = "", model = undefined, effort = undefined }) {
    try {
      const isFollowUp = Boolean(sessionId);
      this.isFollowUp = isFollowUp;
      this.threadId = sessionId || "";
      this.turnStarted = isFollowUp;
      this.nameSet = isFollowUp;
      this._naming = null;
      this.finishing = false;
      this.messages.clear();
      if (cwd) this.job.cwd = cwd;
      if (isFollowUp) {
        this.job.conversation ||= [];
        this.job.conversation.push({ role: "user", text: prompt, at: Date.now() });
      } else {
        this.job.conversation = [{ role: "user", text: prompt, at: Date.now() }];
      }
      const cfg = this.d.settings.delegate.codex || {};
      this.child = spawnCli(codexDesktopBinary(cfg.path), ["app-server"], { cwd: this.job.cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
      /** @type {any} */ (this).trace?.recordFrame("codex.spawn", isFollowUp ? "app-server:resume" : "app-server");
      this.closed = new Promise(resolve => this.child.once("close", resolve));
      this.child.on("error", error => this.finish("error", error.message));
      this.child.stdin.on("error", error => { if (!this.finished && !this.finishing) this.finish("error", error.message); });
      this.child.on("exit", code => { if (!this.finished && !this.finishing) this.finish("error", t("Codex App Server 已退出（{code}）", { code })); });
      // stderr can include diagnostics; keep it bounded and never use it as model output.
      this.child.stderr.on("data", data => { this.job.stderr = redactSecrets(((this.job.stderr || "") + data.toString()).slice(-2000)); });
      this.reader = createInterface({ input: this.child.stdout });
      this.reader.on("line", line => {
        try { this.receive(JSON.parse(line)); }
        catch (error) { this.finish("error", t("Codex 协议响应无效：{msg}", { msg: error.message })); }
      });
      await this.request("initialize", { clientInfo: { name: "agent_deck", version: "1.4.2" }, capabilities: { experimentalApi: true } });
      this.send({ method: "initialized" });
      const effectiveModel = model !== undefined ? model : (this.job.model || "");
      const hasModel = Boolean(effectiveModel && effectiveModel !== "codex-default");
      const effectiveEffort = effort !== undefined ? effort : (this.job.effort || "");
      let threadId = sessionId;
      if (isFollowUp) {
        const resumed = await this.request("thread/resume", {
          threadId: sessionId,
          ...(this.job.cwd ? { cwd: this.job.cwd } : {}),
          ...(hasModel ? { model: effectiveModel } : {}),
          sandbox: sandboxFor(this.job.permission, cfg.sandbox || "workspace-write"),
          approvalPolicy: "on-request",
          ...(effectiveEffort ? { config: { model_reasoning_effort: effectiveEffort } } : {}),
        });
        threadId = resumed?.thread?.id || sessionId;
        if (hasModel && resumed?.model && resumed.model !== effectiveModel) {
          throw new Error(t("Codex 未确认指定模型，任务未发送"));
        }
        this.job.app = this.job.app || "vscode";
        this.job.state = "running";
        this.job.step = t("续聊发送中…");
        if (!this.job.sessionId) this.d.onSession(this.job, threadId);
        this.job.sessionId = threadId;
      } else {
        const projectId = await this.attachProject();
        const result = await this.request("thread/start", {
          ...(hasModel ? { model: effectiveModel } : {}),
          cwd: this.job.cwd, ephemeral: false,
          sandbox: sandboxFor(this.job.permission, cfg.sandbox || "workspace-write"), approvalPolicy: "on-request",
          ...(projectId ? { projectId } : {}),
          ...(effectiveEffort ? { config: { model_reasoning_effort: effectiveEffort } } : {}),
        });
        if (!result.thread?.id || (hasModel && result.model !== effectiveModel)) throw new Error(t("Codex 未确认指定模型，任务未发送"));
        threadId = result.thread.id;
        this.threadId = threadId;
        this.job.app = "vscode";
        this.job.state = "running";
      }
      const started = await this.request("turn/start", {
        threadId,
        ...(hasModel ? { model: effectiveModel } : {}),
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
        input: [{ type: "text", text: prompt }],
      });
      this.turnId = started.turn?.id;
      this.turnStarted = true;
      if (!isFollowUp && !this.job.sessionId) this.d.onSession(this.job, threadId);
    } catch (error) { await this.finish("error", error.message); }
  }
  // Codex Desktop groups threads by project. Use the project that already owns
  // this folder, or create one, so a delegated task does not land in "no project".
  // The project API is experimental: any error just leaves the thread ungrouped.
  async attachProject() {
    const cfg = this.d.settings?.delegate?.codex || {};
    if (cfg.project === false) return "";
    const cwd = String(this.job.cwd || "");
    if (!cwd || !fs.existsSync(cwd) || isScratchCwd(cwd)) return "";
    const roots = path.resolve(cwd);
    let projects;
    try { projects = await this.request("project/list", { limit: 200 }); }
    catch { return ""; }
    const found = (projects?.data || []).find((p) => (p.roots || []).some((r) => sameFolder(r.path, roots)));
    if (found?.id) return found.id;
    const name = this.job.project || projectNameForFolder(this.d.settings, roots) || path.basename(roots);
    try {
      const created = await this.request("project/create", {
        idempotencyKey: `agent-deck:${taskHash(roots)}`,
        name,
        roots: [{ path: roots }],
      });
      const id = created?.project?.id || "";
      if (id) this.d.notice?.(t("已在 Codex 里建立项目「{name}」，这条会话归进去了", { name }), 6000);
      return id;
    } catch { return ""; }
  }
  receive(message) {
    const pending = this.pending.get(message.id);
    if (pending) {
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || t("Codex 请求失败")));
      else pending.resolve(message.result);
      return;
    }
    if (this.finished || this.finishing) return;
    const activeTid = this.job.sessionId || this.threadId;
    if (message.id != null && message.method) {
      if (!this.turnStarted) this.turnStarted = true;
      if (!this.isFollowUp && !this.job.sessionId && this.threadId) this.d.onSession(this.job, this.threadId);
      this.send({
        id: message.id,
        error: {
          code: -32601,
          message: this.isFollowUp
            ? t("Agent Deck 续聊不处理交互请求，请在 Codex Desktop 继续")
            : t("Agent Deck 首轮不处理交互请求，请在 Codex Desktop 继续"),
        },
      });
      this.finish(
        "error",
        this.isFollowUp
          ? t("这一轮需要审批或交互，请在 Codex Desktop 继续")
          : t("首轮需要审批或交互，请在打开的 Codex Desktop 会话中继续"),
      );
      return;
    }
    const params = message.params;
    if (params?.threadId !== activeTid) return;
    if (message.method === "item/completed") {
      if (params.item?.type === "agentMessage") {
        this.messages.set(params.item.id || `message-${this.messages.size}`, params.item.text || "");
        this.job.result = [...this.messages.values()].join("\n\n");
        this.job.lastText = this.job.result.slice(-2000);
      }
      if (!this.nameSet) this.ensureThreadName(activeTid);
    }
    if (message.method === "turn/started") {
      this.turnId = params.turn?.id;
      this.turnStarted = true;
      if (!this.isFollowUp && !this.job.sessionId && this.threadId) this.d.onSession(this.job, this.threadId);
      this.ensureThreadName(activeTid);
    }
    if (message.method === "turn/completed") {
      if (params.turn?.status === "completed") this.finish("done");
      else {
        const status = params.turn?.status || t("未完成");
        this.finish("error", params.turn?.error?.message || (this.isFollowUp ? t("Codex 续聊{status}", { status }) : t("Codex 首轮{status}", { status })));
      }
    }
  }
  async finish(state, error = "") {
    if (this.finished || this.finishing) return;
    this.finishing = true;
    const activeTid = this.job.sessionId || this.threadId;
    // Set thread name after the rollout materializes (turn/start leaves it empty).
    if (!this.isFollowUp && !this.nameSet && this.turnStarted && state !== "cancelled" && activeTid && this.child && this.child.exitCode == null && !this.child.killed) {
      if (this._naming) await Promise.race([this._naming, this.closed]);
      if (!this.nameSet && this.child.exitCode == null && !this.child.killed) {
        await Promise.race([this.ensureThreadName(activeTid, 4000), this.closed]);
      }
    }
    this.finished = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(error || t("Codex 连接已结束"))); }
    this.pending.clear();
    this.job.state = state; this.job.endedAt = Date.now();
    if (this.job.result) this.job.conversation.push({ role: "assistant", text: this.job.result, at: this.job.endedAt });
    if (error) this.job.error = redactSecrets(error).slice(0, 500);
    this.d.saveJobs(); this.d.refreshUI();
    /** @type {any} */ (this).trace?.finalize(state, { error: this.job.error || "", transport: "app-server" });
    if (this.child) {
      if (state !== "done" && activeTid && this.turnId) {
        try { this.send({ id: ++this.nextId, method: "turn/interrupt", params: { threadId: activeTid, turnId: this.turnId } }); } catch { /* already closed */ }
      }
      this.child.stdin.end();
      const kill = setTimeout(() => killChildProcess(this.child, "SIGTERM"), 1500);
      await this.closed;
      clearTimeout(kill); this.reader?.close();
    }
    // Release the session before Desktop resumes it to avoid concurrent writers.
    if (this.job.sessionId && this.turnStarted && state !== "cancelled" && typeof this.openDesktop === "function") {
      try { await this.openDesktop(); }
      catch (error) { this.job.desktopError = error.message; this.d.saveJobs(); }
    }
    if (state === "done") await this.d.onDone(this.job);
    else if (state === "error") this.d.onError(this.job);
  }
  cancel() { return this.finish("cancelled"); }
}
