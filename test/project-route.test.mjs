import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planProjectRoute } from "../src/project-route.js";

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ad-route-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, "repo with spaces"), vaultPath = path.join(base, "vault");
  const notePath = "项目/笔记.md", target = path.join(vaultPath, notePath);
  const rules = path.join(cwd, "AGENTS.md"), link = path.join(cwd, "AGENTS.local.md");
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "# First");
  const plan = opts => planProjectRoute({ cwd, vaultPath, notePath, ...opts });
  return { cwd, vaultPath, target, rules, link, plan };
}

test("route follows a replaced note, preserves existing instructions and removes only its own block", t => {
  const { target, rules, link, plan } = fixture(t);
  const original = "\uFEFF# Rules\r\nKeep this";
  fs.writeFileSync(rules, original);
  const preview = plan();
  assert.equal(preview.remove, false);
  assert.equal(fs.existsSync(link), false);
  try { preview.apply(); } catch (e) {
    if (process.platform !== "win32" || e.code !== "EPERM") throw e;
    assert.equal(fs.existsSync(link), false);
    assert.equal(fs.readFileSync(rules, "utf8"), original);
    return;
  }
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(link, "utf8"), "# First");
  fs.writeFileSync(target + ".next", "# Second");
  fs.renameSync(target + ".next", target);
  assert.equal(fs.readFileSync(link, "utf8"), "# Second");
  assert.ok(fs.readFileSync(rules, "utf8").startsWith(original));
  assert.match(fs.readFileSync(rules, "utf8"), /AGENTS\.local\.md/);
  fs.appendFileSync(rules, "\r\nNew user rules");
  const undo = plan({ notePath: "other.md" });
  assert.equal(undo.remove, true);
  undo.apply();
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(rules, "utf8"), original + "\r\nNew user rules");
  assert.equal(fs.readFileSync(target, "utf8"), "# Second");
});

test("route refuses private, excluded, escaped or changed targets even after preview", t => {
  const { rules, link, target, plan } = fixture(t);
  assert.throws(() => plan({ notePath: "../outside.md" }));
  assert.throws(() => plan({ excludedDirs: ["项目"] }));
  const preview = plan();
  fs.writeFileSync(target, "---\nprivate: true\n---\nsecret");
  assert.throws(() => preview.apply());
  assert.throws(() => plan());
  assert.equal(fs.existsSync(rules), false);
  assert.equal(fs.existsSync(link), false);
});

test("route never clobbers collisions or changed instructions", t => {
  const { rules, link, cwd, plan } = fixture(t);
  const preview = plan();
  fs.writeFileSync(rules, "manual");
  assert.throws(() => preview.apply());
  assert.equal(fs.readFileSync(rules, "utf8"), "manual");
  fs.writeFileSync(link, "mine");
  assert.throws(() => plan());
  assert.equal(fs.readFileSync(link, "utf8"), "mine");
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(cwd, "AGENTS.override.md"), "override");
  assert.throws(() => plan());
});

test("route refuses symlink rules and altered links, allows cleanup after a note is moved", t => {
  const { rules, link, target, plan } = fixture(t);
  try { fs.symlinkSync(target, rules, "file"); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  assert.throws(() => plan());
  fs.unlinkSync(rules);
  plan().apply();
  const existing = fs.readFileSync(rules, "utf8"), dest = fs.readlinkSync(link);
  fs.unlinkSync(link);
  fs.symlinkSync(rules, link, "file");
  assert.throws(() => plan());
  assert.equal(fs.readFileSync(rules, "utf8"), existing);
  fs.unlinkSync(link);
  fs.symlinkSync(dest, link, "file");
  fs.renameSync(target, target + ".moved");
  plan({ notePath: "" }).apply();
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.existsSync(rules), false);
});

test("an empty pre-existing rules file survives removal and hand edits prevent deletion", t => {
  const { rules, link, plan } = fixture(t);
  fs.writeFileSync(rules, "");
  try { plan().apply(); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  const managed = fs.readFileSync(rules, "utf8");
  fs.writeFileSync(rules, managed.replace("read-only", "edited"));
  assert.throws(() => plan());
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  fs.writeFileSync(rules, managed);
  plan().apply();
  assert.equal(fs.readFileSync(rules, "utf8"), "");
});

test("do not shadow existing Harness fallback instructions", t => {
  const { cwd, plan } = fixture(t);
  for (const name of ["CLAUDE.md", "CLAUDE.local.md"]) {
    const file = path.join(cwd, name);
    fs.writeFileSync(file, "keep");
    assert.throws(() => plan());
    fs.unlinkSync(file);
  }
});

test("binding can opt out of injection while keeping the project note", async t => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { ConfirmDialogModal } = await loadPluginBundle('export { ConfirmDialogModal } from "./src/ui/modals/confirm-dialog.js";');
  const { plan, rules, link } = fixture(t);
  const buttons = [];
  const el = {
    addClass() {}, empty() {}, createSpan() {}, createDiv() { return this; },
    createEl(tag) {
      if (tag === "label") return this;
      const input = {};
      if (tag === "button") buttons.push(input);
      return input;
    },
  };
  const preview = plan();
  let bound = false;
  const modal = new ConfirmDialogModal({}, { checkedLabel: "Auto" }, (ok, inject) => {
    if (!ok) return;
    bound = true;
    if (inject) preview.apply();
  });
  modal.contentEl = el;
  modal.close = () => modal.onClose();
  modal.onOpen();
  assert.equal(modal.checkbox.checked, true);
  modal.checkbox.checked = false;
  buttons[1].onclick();
  assert.equal(bound, true);
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.existsSync(rules), false);

  buttons.length = 0;
  const optOutDefault = new ConfirmDialogModal({}, { checkedLabel: "Auto", defaultChecked: false });
  optOutDefault.contentEl = el;
  optOutDefault.onOpen();
  assert.equal(optOutDefault.checkbox.checked, false);
});

test("route removes formatted AGENTS.md block, guards edited text with ROUTE_CONFLICT, and localizes missing dirs", t => {
  const { cwd, vaultPath, rules, link, plan } = fixture(t);
  assert.throws(() => planProjectRoute({ cwd: path.join(cwd, "missing"), vaultPath, notePath: "项目/笔记.md" }), (err) => !/ENOENT/.test(err.message));

  fs.writeFileSync(rules, "# Existing\n");
  try { plan().apply(); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  const managed = fs.readFileSync(rules, "utf8");
  // Simulate Markdown formatter collapsing all blank lines before marker and trimming trailing newline
  const formatted = managed.replace(/\n+<!-- agent-deck-project:/, "\n<!-- agent-deck-project:").trimEnd();
  fs.writeFileSync(rules, formatted + "\n# After");
  plan().apply();
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(rules, "utf8"), "# Existing\n# After");

  // Re-apply and verify edited prompt text throws ROUTE_CONFLICT
  fs.writeFileSync(rules, "# Existing\n");
  plan().apply();
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8").replace("read-only", "tampered"));
  assert.throws(() => plan(), (err) => err.code === "ROUTE_CONFLICT");
});
