// Agent Deck — workspace commands: task planner, board toggle, workbench index, payloads & skills.

import { resolveDataPaths } from "../data-paths.js";
import { MarkdownView } from "obsidian";
import { dayKeyToday } from "../constants.js";
import { blockAt } from "../delegation/payload.js";
import { ancestorLines } from "../core/outline.js";
import { resolveDispatchFolder } from "../projects/folders.js";
import { dispatchRefresh } from "../ui/editor/editor-refresh.js";
import { mentionOptions, mentionTrigger } from "../delegation/task-mentions.js";
import { buildPlanMarkdown, parsePlan, planSlug, plannerFixPrompt, plannerPrompt } from "./planner.js";
import { callJsonModelWithRetry } from "../dream/parser.js";
import { buildWorkbenchNote } from "../projects/workbench-note.js";
import { SKILL_DIR, nextCardContent, scanSkills, skillIndexMarkdown } from "../infra/skill-cards.js";
import { extractTaskBoardGroups } from "../projects/workbench.js";
import { runJournalModel } from "../llm.js";
import { t } from "../i18n.js";
import { normalizeEol } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

// 把光标所在那一条当作目标，拆成一份能被分形看板直接接住的 task.md。
export async function planTask(plugin) {
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  const active = resolveKernelContext(plugin).host.app.workspace.getActiveViewOfType(MarkdownView);
  const view = file ? (active && active.file?.path === file.path ? ((!active.getMode || active.getMode() === "source") ? active : null) : resolveKernelContext(plugin).host.sourceViewForPath(file.path)) : null;
  if (!file || !view?.editor) return resolveKernelContext(plugin).host.notice(t("请先打开要规划的笔记，把光标放在目标那一行"));
  const lines = view.editor.getValue().split("\n");
  const block = blockAt(lines, view.editor.getCursor().line);
  const goal = String(block?.text || "").replace(/^\s*(?:[-*+]|\d+[.)])\s*/, "").trim();
  if (!goal) return resolveKernelContext(plugin).host.notice(t("光标那一行没有内容，先写上要拆解的目标"));
  const notice = resolveKernelContext(plugin).host.notice(t("正在拆解目标…"), 0);
  try {
    const plan = await callJsonModelWithRetry(runJournalModel, plannerPrompt(goal), resolveKernelContext(plugin).host.settings, {
      automatic: false,
      buildFixPrompt: (raw) => plannerFixPrompt(raw),
      parse: parsePlan,
    });
    const dir = resolveDataPaths(resolveKernelContext(plugin).host.settings).tasksDir;
    const name = `${dayKeyToday(resolveKernelContext(plugin).host.settings)}-${planSlug(plan.title)}.md`;
    const target = `${dir}/${name}`;
    const text = buildPlanMarkdown({ ...plan, goal, by: "agent-deck/planner" });
    await resolveKernelContext(plugin).journal.writeVaultFile(target, text);
    // 生成物直接当看板文件：打开就是看板，人可以在上面拖拽增删。
    (resolveKernelContext(plugin).host.settings.taskBoardFiles ||= {})[target] = true;
    const [group] = extractTaskBoardGroups(text, { trackedIds: new Set(), trigger: mentionTrigger(plugin), fileBoard: true });
    if (group) {
      const views = (resolveKernelContext(plugin).host.settings.taskBoardViews ||= {});
      if (group.key) views[group.key] = "board";
      if (group.stableKey) views[group.stableKey] = "board";
    }
    await resolveKernelContext(plugin).host.saveSettings();
    dispatchRefresh(plugin);
    resolveKernelContext(plugin).host.notice(t("已生成 {n} 步规划：{path}", { n: plan.steps.length, path: target }), 8000);
    await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("规划没做成：{error}", { error: e.message }), 9000);
  } finally {
    notice?.hide?.();
  }
}

// 文件级看板：整篇笔记直接以看板打开（没有母项结构时合成一个根）。
export function toggleBoardFile(plugin) {
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  if (!file) return resolveKernelContext(plugin).host.notice(t("请先打开一篇笔记"));
  const map = (resolveKernelContext(plugin).host.settings.taskBoardFiles ||= {});
  if (map[file.path]) { delete map[file.path]; resolveKernelContext(plugin).host.notice(t("已取消看板文件：{path}", { path: file.path })); }
  else { map[file.path] = true; resolveKernelContext(plugin).host.notice(t("已设为看板文件：{path}", { path: file.path })); }
  resolveKernelContext(plugin).host.saveSettings();
  dispatchRefresh(plugin);
}

// 工作台总览：把散落的生成物聚到一页，只做索引，不复制内容。
export async function refreshWorkbenchNote(plugin) {
  const boardFiles = Object.keys(resolveKernelContext(plugin).host.settings.taskBoardFiles || {}).filter((p) => resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(p));
  const audit = resolveKernelContext(plugin).memory.dreaming.storeMode ? await resolveKernelContext(plugin).memory.dreaming.audit() : { entries: [], unverified: [], noSource: [] };
  const tasks = [];
  const folder = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(resolveDataPaths(resolveKernelContext(plugin).host.settings).tasksDir);
  for (const child of folder?.children || []) if (String(child.path).endsWith(".md")) tasks.push(child.path);
  tasks.sort().reverse();
  const text = buildWorkbenchNote({
    boardFiles,
    memoryDir: resolveKernelContext(plugin).memory.dreaming.dir,
    memory: { total: audit.entries.length, pending: audit.unverified.length, noSource: audit.noSource.length },
    tasks: tasks.slice(0, 8),
  });
  const target = resolveDataPaths(resolveKernelContext(plugin).host.settings).workbench;
  await resolveKernelContext(plugin).journal.writeVaultFile(target, text);
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
  resolveKernelContext(plugin).host.notice(t("工作台已刷新：{path}", { path: target }), 6000);
}

// 派发载荷会越积越多：超过 30 天且没有被任何笔记引用的，移到 派发/归档/YYYY-MM/。
export async function archivePayloads(plugin, { days = 30, write = true } = {}) {
  const dir = resolveDataPaths(resolveKernelContext(plugin).host.settings).draftsDir;
  const folder = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(dir);
  if (!folder) return resolveKernelContext(plugin).host.notice(t("还没有派发载荷"));
  const cutoff = Date.now() - days * 86400000;
  const linked = new Set();
  for (const targets of Object.values(resolveKernelContext(plugin).host.app.metadataCache.resolvedLinks || {})) {
    for (const target of Object.keys(targets)) linked.add(String(target));
  }
  const moved = [];
  let kept = 0;
  for (const child of folder.children || []) {
    if (!String(child.path).endsWith(".md") || String(child.path).includes("/归档/")) continue;
    const raw = await resolveKernelContext(plugin).host.app.vault.read(child);
    const created = Date.parse((/^created: (.+)$/m.exec(raw) || [])[1] || "");
    if (!Number.isFinite(created) || created >= cutoff) continue;
    if (linked.has(String(child.path).replace(/\.md$/, ""))) { kept++; continue; }
    const month = new Date(created).toISOString().slice(0, 7);
    const target = `${dir}/归档/${month}/${String(child.path).split("/").pop()}`;
    if (!write) { moved.push(target); continue; }
    const parent = `${dir}/归档/${month}`;
    if (!resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(parent)) await resolveKernelContext(plugin).host.app.vault.createFolder(parent);
    await resolveKernelContext(plugin).host.app.vault.rename(child, target);
    moved.push(target);
  }
  resolveKernelContext(plugin).host.notice(t("归档 {moved} 个载荷；{kept} 个仍被笔记引用，保留", { moved: moved.length, kept }), 8000);
  return { moved, kept };
}

// 载荷在派发后被人改过 = 人的真实意图，可以单独取用（不进通用记忆）。
export async function listEditedPayloads(plugin) {
  const crypto = await import("crypto");
  const edited = [];
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs || {})) {
    if (!job.payloadPath) continue;
    const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(job.payloadPath);
    if (!file) continue;
    const raw = await resolveKernelContext(plugin).host.app.vault.read(file);
    const hash = crypto.createHash("sha256").update(normalizeEol(raw)).digest("hex").slice(0, 16);
    if (hash !== job.payloadHash) edited.push(job.payloadPath);
  }
  if (!edited.length) return resolveKernelContext(plugin).host.notice(t("还没有被改过的载荷"));
  const text = ["# 被改过的派发载荷", "", ...edited.map((p) => `- [[${p.replace(/\.md$/, "")}]]`)].join("\n");
  const target = resolveDataPaths(resolveKernelContext(plugin).host.settings).changedDrafts;
  await resolveKernelContext(plugin).journal.writeVaultFile(target, text);
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
  resolveKernelContext(plugin).host.notice(t("有 {n} 个载荷被改过：{path}", { n: edited.length, path: target }), 8000);
}

// 只生成草稿：不发送。草稿以双链挂回任务块，用户改完再走委派按钮，届时优先用这份草稿。
export async function makeDispatchDraft(plugin) {
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  const active = resolveKernelContext(plugin).host.app.workspace.getActiveViewOfType(MarkdownView);
  const view = file ? (active && active.file?.path === file.path ? ((!active.getMode || active.getMode() === "source") ? active : null) : resolveKernelContext(plugin).host.sourceViewForPath(file.path)) : null;
  if (!file || !view?.editor) return resolveKernelContext(plugin).host.notice(t("请先打开笔记，把光标放在要派发的那一条上"));
  try {
    const lines = view.editor.getValue().split("\n");
    const block = blockAt(lines, view.editor.getCursor().line);
    if (!block) return resolveKernelContext(plugin).host.notice(t("光标要放在一个列表项里"));
    const opts = mentionOptions(plugin, { file, lines, block, line: block.start, destination: "background" });
    const resolved = await resolveKernelContext(plugin).delegation.delegator.resolveBlockContext(opts, t("光标要放在一个列表项里"));
    const target = resolveDispatchFolder({
      settings: resolveKernelContext(plugin).host.settings,
      agentCwd: resolveKernelContext(plugin).host.settings.delegate?.[opts.agent]?.cwd || "",
      vaultPath: resolveKernelContext(plugin).host.vaultPath,
      notePath: file.path || "",
      contextLines: ancestorLines(lines, block.start),
      blockText: block.text,
    });
    resolved.projectName = target.projectName || "";
    resolved.cwd = target.folder || resolveKernelContext(plugin).host.vaultPath;
    await resolveKernelContext(plugin).delegation.delegator.enrichPrompt(resolved);
    const payload = await resolveKernelContext(plugin).delegation.delegator.writeTaskPayload(resolved, opts.agent, {
      draft: true,
      model: opts.model !== undefined ? opts.model : resolveKernelContext(plugin).tracking.defaultModel(opts.agent),
      effort: opts.effort || resolveKernelContext(plugin).host.settings.delegate?.[opts.agent]?.effort || "",
      cwd: resolved.cwd,
      project: resolved.projectName,
    });
    if (!payload) return resolveKernelContext(plugin).host.notice(t("草稿没写出来，看控制台"));
    resolveKernelContext(plugin).host.notice(t("草稿已生成：{path}。改完它，再用委派按钮发送", { path: payload.path }), 9000);
  } catch (e) { resolveKernelContext(plugin).host.notice(String(e.message || e), 8000); }
}

// 把外部 Skill 目录映射成库内笔记：不搬文件、不做软链，只在 frontmatter 记真实路径。
export async function refreshSkillCards(plugin) {
  try {
    const skills = scanSkills();
    if (!skills.length) return resolveKernelContext(plugin).host.notice(t("没扫到任何 Skill 目录"));
    const vault = resolveKernelContext(plugin).host.app.vault;
    if (!vault.getAbstractFileByPath(SKILL_DIR)) await vault.createFolder(SKILL_DIR);
    let created = 0, updated = 0, edited = 0;
    const at = new Date().toISOString().slice(0, 10);
    for (const skill of skills) {
      const target = `${SKILL_DIR}/${skill.name}.md`;
      const file = vault.getAbstractFileByPath(target);
      if (!file) { await vault.create(target, nextCardContent(skill, "", at).content); created++; continue; }
      const next = nextCardContent(skill, await vault.read(file), at);
      if (next.edited) { edited++; await vault.modify(file, next.content); continue; }
      await vault.modify(file, next.content); updated++;
    }
    const indexTarget = `${SKILL_DIR}/索引.md`;
    const indexText = skillIndexMarkdown(skills);
    const indexFile = vault.getAbstractFileByPath(indexTarget);
    if (indexFile) await vault.modify(indexFile, indexText); else await vault.create(indexTarget, indexText);
    resolveKernelContext(plugin).host.notice(t("技能卡：新建 {created}、更新 {updated}、保留手改 {edited}；索引见 {path}", { created, updated, edited, path: indexTarget }), 9000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("刷新技能卡失败：{error}", { error: e.message }), 9000); }
}
