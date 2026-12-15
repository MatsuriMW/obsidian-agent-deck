import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const {
  ProjectMetaModal,
  applyStructuredRuleEdits,
  canPickNativeFile,
  countProjectRefs,
  createProjectRuleFile,
  invalidateProjectRuleCache,
  normalizeProjectRefs,
  parseProjectRuleMarkdown,
  pickNativeFile,
  readProjectRuleSnapshot,
  resolveEffectiveProjectMeta,
  resolveProjectRuleFiles,
  setLanguage,
  writeProjectRuleFile,
} = await loadPluginBundle(`
  export * from "./src/project-rules.js";
  export * from "./src/ui/project-board/project-meta-modal.js";
  export { canPickNativeFile, pickNativeFile } from "./src/project-folders.js";
  export { setLanguage } from "./src/i18n.js";
`);
setLanguage("en");

function element(tag = "div", opts = {}) {
  const el = createFakeElement(tag, opts);
  el.createEl = (childTag, o = {}) => el.appendChild(element(childTag, o));
  el.createDiv = (o = {}) => el.createEl("div", o);
  el.createSpan = (o = {}) => el.createEl("span", o);
  el.appendChild = (child) => {
    child.parent = el;
    el.children.push(child);
    return child;
  };
  el.empty = () => {
    for (const c of el.children) c.parent = null;
    el.children.length = 0;
    el.textContent = "";
  };
  return el;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ad-projrules-"));
}

test("resolveProjectRuleFiles detects AGENTS.md/CLAUDE.md and deduplicates symlinks", () => {
  const dir = makeTempDir();
  try {
    const empty = resolveProjectRuleFiles(dir);
    assert.equal(empty.hasLocalDir, true);
    assert.deepEqual(empty.files, []);
    assert.equal(empty.activeFile, "");

    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Claude Only\n");
    const claudeOnly = resolveProjectRuleFiles(dir);
    assert.equal(claudeOnly.activeFile, "CLAUDE.md");

    // Symlinked AGENTS.md -> CLAUDE.md deduplicates to one target
    fs.symlinkSync(path.join(dir, "CLAUDE.md"), path.join(dir, "AGENTS.md"));
    const linked = resolveProjectRuleFiles(dir);
    assert.equal(linked.files.length, 1);
    assert.equal(linked.activeFile, "AGENTS.md");

    // Independent AGENTS.md + CLAUDE.md exposes both and honors preferredFile
    fs.unlinkSync(path.join(dir, "AGENTS.md"));
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Agents\n");
    const both = resolveProjectRuleFiles(dir, { preferredFile: "CLAUDE.md" });
    assert.deepEqual(both.files.map((f) => f.name), ["AGENTS.md", "CLAUDE.md"]);
    assert.equal(both.activeFile, "CLAUDE.md");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseProjectRuleMarkdown extracts Goals/Non-Goals, skips code fences & route blocks, and computes fallback summary", () => {
  const md = [
    "# Demo Repo",
    "",
    "```markdown",
    "## Goals",
    "- Ignored inside code block",
    "```",
    "",
    "## 项目目标（Goals）",
    "- **Markdown** stays canonical",
    "- Fast tests",
    "",
    "## 非目标（Non-Goals）",
    "- No UI frameworks",
    "",
    "## Architecture",
    "- Kept untouched",
    "",
    "<!-- agent-deck-project:v1 abc123 new -->",
    "Before answering, read `AGENTS.local.md`.",
    "<!-- /agent-deck-project -->",
    "",
  ].join("\n");

  const parsed = parseProjectRuleMarkdown(md);
  assert.equal(parsed.hasGoalsSection, true);
  assert.equal(parsed.hasNonGoalsSection, true);
  assert.equal(parsed.goals, "- **Markdown** stays canonical\n- Fast tests");
  assert.equal(parsed.nonGoals, "- No UI frameworks");
  assert.equal(parsed.goalsPreview, "Markdown stays canonical · Fast tests");
  assert.equal(parsed.nonGoalsPreview, "No UI frameworks");

  const fallback = parseProjectRuleMarkdown("# Plain Repo\n\nAlways run `npm test` before merge.\nUse TypeScript strict mode.\n");
  assert.equal(fallback.hasGoalsSection, false);
  assert.equal(fallback.hasNonGoalsSection, false);
  assert.equal(fallback.summary, "Always run npm test before merge. · Use TypeScript strict mode.");
});

test("applyStructuredRuleEdits updates losslessly, preserves CRLF & route block, and avoids empty dirty diffs", () => {
  const original = [
    "# Repo",
    "",
    "## Goals",
    "- Old goal",
    "",
    "## Non-Goals",
    "- Old nongoal",
    "",
    "## Notes",
    "Keep formatting intact.",
    "",
    "<!-- agent-deck-project:v1 0123456789abcdef keep -->",
    "Before answering, read `AGENTS.local.md`.",
    "<!-- /agent-deck-project -->",
    "",
  ].join("\r\n");

  const updated = applyStructuredRuleEdits(original, {
    goals: "- New goal A\n- New goal B",
    updateGoals: true,
    updateNonGoals: false,
  });
  assert.equal(updated.changed, true);
  assert.equal(updated.content.includes("\r\n"), true, "CRLF line endings preserved");
  assert.equal(updated.content.includes("- New goal A\r\n- New goal B"), true);
  assert.equal(updated.content.includes("- Old nongoal"), true);
  assert.equal(updated.content.includes("Keep formatting intact."), true);
  assert.equal(updated.content.includes("<!-- agent-deck-project:v1 0123456789abcdef keep -->"), true);

  // Plain rule file without Goals/Non-Goals: empty structured save makes zero edits
  const plain = "# Repo\n\nFollow ESLint rules.\n";
  const noop = applyStructuredRuleEdits(plain, { goals: "", nonGoals: "", updateGoals: true, updateNonGoals: true });
  assert.equal(noop.changed, false);
  assert.equal(noop.content, plain);

  // Providing Goals inserts ## Goals right below # Repo
  const inserted = applyStructuredRuleEdits(plain, { goals: "- Ship cleanly", updateGoals: true });
  assert.equal(inserted.changed, true);
  assert.equal(inserted.content, "# Repo\n\n## Goals\n\n- Ship cleanly\n\nFollow ESLint rules.\n");
});

test("readProjectRuleSnapshot, writeProjectRuleFile, createProjectRuleFile, and resolveEffectiveProjectMeta sync live with conflict detection", () => {
  const dir = makeTempDir();
  try {
    const missing = resolveEffectiveProjectMeta({ remark: "Local memo", goals: "Old local goal" }, dir);
    assert.equal(missing.ruleFile, "");
    assert.equal(missing.goals, "Old local goal");
    assert.equal(missing.remark, "Local memo");

    const created = createProjectRuleFile(dir, "AGENTS.md", { title: "Alpha", goals: "- Goal 1", nonGoals: "- NG 1" });
    assert.equal(created.exists, true);
    assert.equal(created.activeFile, "AGENTS.md");
    assert.equal(created.parsed.goals, "- Goal 1");
    assert.throws(() => createProjectRuleFile(dir, "AGENTS.md", {}), { code: "EEXIST" });

    // External edit invalidates mtime/size cache cleanly
    const rulePath = path.join(dir, "AGENTS.md");
    const snap1 = readProjectRuleSnapshot(dir);
    fs.writeFileSync(rulePath, "# Alpha\n\n## Goals\n\n- Goal from CLI\n", "utf8");
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(rulePath, future, future);
    const snap2 = readProjectRuleSnapshot(dir);
    assert.equal(snap2.parsed.goals, "- Goal from CLI");

    const eff = resolveEffectiveProjectMeta({ remark: "Obsidian note", refNotes: ["Projects/Alpha.md"] }, dir);
    assert.equal(eff.goalsPreview, "Goal from CLI");
    assert.equal(eff.ruleFile, "AGENTS.md");
    assert.equal(eff.remark, "Obsidian note");
    assert.deepEqual(eff.refNotes, ["Projects/Alpha.md"]);

    // Stale hash raises RULE_CONFLICT; force overwrites cleanly
    assert.throws(
      () => writeProjectRuleFile(rulePath, "# Overwrite\n", { expectedHash: snap1.hash }),
      (err) => err?.code === "RULE_CONFLICT",
    );
    const forced = writeProjectRuleFile(rulePath, "# Alpha\n\nRun `npm test`.\n", { expectedHash: snap1.hash, force: true });
    assert.ok(forced.hash);
    const fallbackEff = resolveEffectiveProjectMeta({}, dir);
    assert.equal(fallbackEff.ruleFile, "AGENTS.md");
    assert.equal(fallbackEff.ruleSummary, "Run npm test.");
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ProjectMetaModal defaults to raw tab when rule lacks Goals/Non-Goals, avoids dirty writes on remark-only edits, and exposes rule summary on banner", () => {
  const dir = makeTempDir();
  try {
    const rulePath = path.join(dir, "CLAUDE.md");
    const plainContent = "# Plain Rule\n\nAlways keep tests green.\n";
    fs.writeFileSync(rulePath, plainContent, "utf8");
    const app = { vault: { getMarkdownFiles: () => [], getAllLoadedFiles: () => [] }, fileManager: {} };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } }, views: [] };

    const savedPayloads = [];
    const modal = new ProjectMetaModal(app, plugin, {
      title: "Plain Project",
      cwd: dir,
      detail: { remark: "Before" },
      onSave: (next) => savedPayloads.push(next),
    });
    modal.contentEl = element();
    modal.onOpen();
    assert.equal(modal.mode, "raw", "plain CLAUDE.md opens directly in Raw editor tab");
    const segBtns = modal.contentEl.findAll((el) => el.classList.contains("ad-seg__btn"));
    assert.ok(segBtns.some((b) => b.textContent === "Source" && b.classList.contains("is-on")), "reuses shared .ad-seg__btn.is-on for mode tabs");

    // Switch to Structured, edit only remark, and save -> CLAUDE.md untouched
    modal._switchMode("structured");
    const tas = modal.contentEl.findAll((el) => el.tagName === "TEXTAREA");
    assert.equal(tas.length, 3);
    tas[2].value = "Updated local remark";
    tas[2].oninput();
    modal.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.equal(fs.readFileSync(rulePath, "utf8"), plainContent);
    assert.equal(savedPayloads[0].remark, "Updated local remark");

    // Edit in Raw mode and verify write-back + banner fallback summary
    const modal2 = new ProjectMetaModal(app, plugin, {
      title: "Plain Project",
      cwd: dir,
      detail: {},
      onSave: () => {},
    });
    modal2.contentEl = element();
    modal2.onOpen();
    const rawTa = modal2.contentEl.findAll((el) => el.tagName === "TEXTAREA")[0];
    rawTa.value = "# Plain Rule\n\nUpdated rule body line.\n";
    rawTa.oninput();
    modal2.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.equal(fs.readFileSync(rulePath, "utf8"), "# Plain Rule\n\nUpdated rule body line.\n");

    const effRule = resolveEffectiveProjectMeta({}, dir);
    assert.equal(effRule.ruleFile, "CLAUDE.md");
    assert.equal(effRule.ruleSummary, "Updated rule body line.");
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("normalizeProjectRefs, pickNativeFile, and ProjectMetaModal support 4-source references including external local files", async () => {
  const dir = makeTempDir();
  const extDir = makeTempDir();
  try {
    const extFile = path.join(extDir, "design-spec.pdf");
    fs.writeFileSync(extFile, "pdf-bytes");

    const refs = normalizeProjectRefs({
      refNotes: ["Notes/A.md", "Notes/A.md", " "],
      refFiles: [extFile, `${extFile}`, ""],
      refFolders: [extDir, `${extDir}/`],
    });
    assert.deepEqual(refs, {
      refNotes: ["Notes/A.md"],
      refFiles: [extFile],
      refFolders: [extDir],
    });
    assert.equal(countProjectRefs(refs), 3);

    const app = {
      vault: { getMarkdownFiles: () => [], getAllLoadedFiles: () => [] },
      fileManager: {},
      hostBridge: {
        pickFile: async ({ defaultPath }) => {
          assert.equal(defaultPath, dir);
          return extFile;
        },
        pickFolder: async () => extDir,
      },
    };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } }, views: [] };

    const extFileNorm = extFile.replace(/\\/g, "/");
    assert.equal(canPickNativeFile({ app }), true);
    assert.equal(await pickNativeFile(dir, { app }), extFileNorm);

    const saved = [];
    const modal = new ProjectMetaModal(app, plugin, {
      title: "Four Refs",
      cwd: dir,
      detail: {},
      onSave: (next) => saved.push(next),
    });
    modal.contentEl = element();
    modal.onOpen();

    const addBar = modal.contentEl.findAll((el) => el.classList.contains("ad-projmeta__adds"))[0];
    assert.ok(addBar, "reference add toolbar renders");
    assert.deepEqual(
      addBar.children.map((btn) => btn.textContent),
      ["+ Reference note", "+ Local file", "+ Vault folder", "+ Local folder"],
    );

    // Click "+ Local file", confirm chip rendered, and save
    await addBar.children[1].onclick();
    const chipLabels = modal.contentEl.findAll((el) => el.classList.contains("ad-projmeta__label")).map((el) => el.textContent);
    assert.deepEqual(chipLabels, ["design-spec.pdf"]);

    modal.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.deepEqual(saved[0].refFiles, [extFileNorm]);
    assert.deepEqual(resolveEffectiveProjectMeta(saved[0], dir).refFiles, [extFileNorm]);
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test("ProjectMetaModal renders collapsed Advanced options with symlink action only when onProjectRoute is provided", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-projmeta-adv-"));
  try {
    const app = { vault: { getMarkdownFiles: () => [] }, metadataCache: {} };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } } };
    const calls = [];

    const withRoute = new ProjectMetaModal(app, plugin, {
      title: "With Route",
      cwd: dir,
      detail: {},
      onProjectRoute: () => calls.push("routed"),
      onSave: () => {},
    });
    withRoute.contentEl = element();
    withRoute.onOpen();

    const adv = withRoute.contentEl.findAll((el) => el.tagName === "DETAILS" && el.classList.contains("ad-projmeta__advanced"))[0];
    assert.ok(adv, "advanced <details> renders when onProjectRoute is supplied");
    assert.equal(adv.getAttribute("open"), undefined, "advanced <details> starts collapsed");
    const summary = adv.findAll((el) => el.tagName === "SUMMARY")[0];
    assert.equal(summary?.textContent, "Advanced options");
    const btn = adv.findAll((el) => el.tagName === "BUTTON" && el.classList.contains("ad-projmeta__advbtn"))[0];
    assert.ok(btn, "symlink action button renders inside collapsed details");
    assert.equal(btn.all().some((el) => el.textContent.includes("Project note symlink")), true);
    btn.onclick();
    assert.deepEqual(calls, ["routed"]);

    const withoutRoute = new ProjectMetaModal(app, plugin, {
      title: "Without Route",
      cwd: dir,
      detail: {},
      onSave: () => {},
    });
    withoutRoute.contentEl = element();
    withoutRoute.onOpen();
    assert.equal(
      withoutRoute.contentEl.findAll((el) => el.classList.contains("ad-projmeta__advanced")).length,
      0,
      "advanced <details> omitted when onProjectRoute is absent",
    );
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
