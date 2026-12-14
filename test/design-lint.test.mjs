import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  AGENT_DECK_DESIGN_CONFIG,
  checkCssDesignRules,
  checkJsInlineDesignSlop,
  runDesignLint,
} from "../scripts/lint-design.mjs";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(ROOT_DIR, "scripts", "lint-design.mjs");

test("anti-AI-slop CSS & JS lint passes cleanly on the real agent-deck codebase", () => {
  const res = runDesignLint();
  assert.equal(res.ok, true, res.errors.join("\n"));
  assert.ok(res.cssCount >= 18);
  assert.ok(res.jsCount >= 100);
});

test("anti-AI-slop CSS rules block literal font-family, edge highlights, glows, uppercase, backdrop, gradient-text, gradients, important, and hardcoded colors", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .x-card {
        font-family: "Inter", sans-serif;
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
        border-top: 1px solid rgba(255, 255, 255, 0.12);
        text-transform: uppercase;
        letter-spacing: 0.12em;
        backdrop-filter: blur(12px);
        -webkit-background-clip: text;
        background: linear-gradient(135deg, #8b5cf6, #3b82f6);
        color: #8b5cf6;
        display: flex !important;
      }
      .x-glow {
        box-shadow: 0 0 24px rgba(139, 92, 246, 0.35);
      }
    `,
  });

  assert.ok(errs.some((e) => e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("inset")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("specular border")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("24px neon/ambient glow")));
  assert.ok(errs.some((e) => e.includes("[no-uppercase-slop]") && e.includes("text-transform")));
  assert.ok(errs.some((e) => e.includes("[no-uppercase-slop]") && e.includes("letter-spacing")));
  assert.ok(errs.some((e) => e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("[no-gradient-text]")));
  assert.ok(errs.some((e) => e.includes("[no-decorative-gradient]")));
  assert.ok(errs.some((e) => e.includes("[no-hardcoded-color]")));
  assert.ok(errs.some((e) => e.includes("[no-important-slop]")));
});

test("anti-AI-slop CSS rules resist multiline, comment-injection, casing, rem/text/filter glow, logical borders, and font-shorthand bypasses", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .x-bypass {
          FONT-FAMILY: "Inter" /* var(--font-interface) */;
          font: 600 12px "Inter", sans-serif;
          TEXT-TRANSFORM: /* hide */ UPPERCASE;
          letter-spacing: 0.12rem;
          letter-spacing: 2px;
          box-shadow:
            0 2px 4px rgba(0, 0, 0, 0.1),
            0 0 18px rgba(99, 102, 241, 0.35);
          text-shadow: 0 0 14px var(--ad-accent);
          filter: brightness(1.05) drop-shadow(0 0 12px var(--ad-accent));
          border: 1px solid rgb(255 255 255 / 12%);
          border-block-start: 1px solid rgba(255, 255, 255, 0.1);
          outline: 1px solid rgba(255, 255, 255, 0.12);
          color: oklch(0.7 0.2 280);
        }
        & .x-rem-glow {
          box-shadow: 0 0 1rem var(--ad-accent);
        }
        & .x-multiline-inset {
          box-shadow:
            inset
            0 1px 0 rgb(255 255 255 / 14%);
        }
      }
    `,
  });

  assert.equal(errs.filter((e) => e.includes("[no-literal-font-family]")).length, 2);
  assert.equal(errs.filter((e) => e.includes("[no-uppercase-slop]")).length, 3);
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("18px neon/ambient glow")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("14px neon/ambient glow in text-shadow")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("12px neon/ambient glow in drop-shadow()")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("1rem neon/ambient glow")));
  assert.equal(errs.filter((e) => e.includes("specular border")).length, 3);
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("inset")));
  assert.ok(errs.some((e) => e.includes("[no-hardcoded-color]")));
});

test("anti-AI-slop CSS rules allow host tokens, emoji fallbacks, dark bottom bevels, directional shadows, font shorthand, and @media print", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-panel {
          font-family: var(--ad-figure), 'Apple Color Emoji', 'Segoe UI Emoji';
          font: 12.5px/1.65 var(--ad-figure);
          letter-spacing: 1px;
          border: 1px solid var(--ad-line);
          color: var(--ad-agent, #777);
          background: color-mix(in srgb, var(--ad-accent, #746d94) 12%, transparent);
          box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.12), 0 10px 30px rgba(0, 0, 0, 0.08);
          filter: drop-shadow(0 3px 10px rgba(0, 0, 0, 0.08));
        }
        & .ad-panel:focus-visible {
          box-shadow: 0 0 0 2px var(--interactive-accent);
        }
        @media print {
          & .ad-panel { background: #ffffff !important; color: #1a1a1a !important; }
        }
      }
    `,
    "base/tokens.css": `
      .ad-view {
        --ad-accent: #746d94;
        --ad-figure: "SF Mono", "JetBrains Mono", ui-monospace, monospace;
      }
    `,
    "views/memory-graph.css": `
      .ad-mg-hud {
        backdrop-filter: blur(10px);
      }
    `,
  }, AGENT_DECK_DESIGN_CONFIG);

  assert.deepEqual(errs, []);
});

test("JS inline style guard blocks direct, computed, Object.assign, setCssStyles/Props, and priority bypasses while allowing dynamic tokens", () => {
  const errs = checkJsInlineDesignSlop({
    "bad-ui.js": `
      const r = /https:\\/\\//;
      export function render(el) {
        el.style.fontFamily = "Inter, sans-serif";
        el.style["textTransform"] = "uppercase";
        el.style.color = "#8b5cf6";
        el.style.borderBlockStart = "1px solid rgba(255, 255, 255, 0.1)";
        el?.style?.setProperty("backdrop-filter", "blur(8px)");
        el.style["setProperty"]("color", "var(--ad-ink)", "important");
        el.style.cssText = "background: linear-gradient(90deg, #a855f7, #3b82f6)";
        el.setAttribute("style", "text-transform: uppercase");
        Object.assign(el.style, { fontFamily: "Inter", textTransform: "uppercase" });
        el.setCssStyles({ backdropFilter: "blur(8px)" });
        el.setCssProps({ "font-family": "Inter" });
      }
    `,
    "good-ui.js": `
      export function render(seg, a) {
        seg.style.background = a.color;
        seg.style.fontFamily = "var(--ad-figure)";
        seg.style.setProperty("--ad-agent", a.color);
      }
    `,
  });

  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:4") && e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:5") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:6") && e.includes("[no-hardcoded-color]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:7") && e.includes("[no-edge-highlight-or-glow]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:8") && e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:9") && e.includes("[no-important-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:10") && e.includes("[no-decorative-gradient]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:11") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:12") && e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:12") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:13") && e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:14") && e.includes("[no-literal-font-family]")));
  assert.equal(errs.some((e) => e.includes("src/good-ui.js")), false);
});

test("inline suppression requires explicit '-- <reason>'", () => {
  const withoutReason = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-a {
          /* design-lint-disable-next-line no-uppercase-slop */
          text-transform: uppercase;
        }
      }
    `,
  });
  assert.ok(withoutReason.some((e) => e.includes("[suppression-reason]")));
  assert.ok(withoutReason.some((e) => e.includes("[no-uppercase-slop]")));

  const withReason = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-a {
          /* design-lint-disable-next-line no-uppercase-slop -- HTTP verb badge */
          text-transform: uppercase;
        }
      }
    `,
  });
  assert.deepEqual(withReason, []);
});

test("settings scope guard enforces .ad-settings root across top-level and @container/@media blocks", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-row { display: grid; }
      }
      @container ad-settings (max-width: 520px) {
        .ad-settings { & .ad-row { gap: 8px; } }
        .ad-leaked-row { gap: 4px; }
      }
      .ad-unscoped-btn { padding: 4px; }
    `,
  });
  assert.equal(errs.filter((e) => e.includes("[no-unscoped-settings-selector]")).length, 2);
  assert.ok(errs.some((e) => e.includes(".ad-leaked-row")));
  assert.ok(errs.some((e) => e.includes(".ad-unscoped-btn")));
});

test(":root pollution guard and base/inline-note.css scope guard allow scoped selectors and block global leaks", () => {
  const clean = checkCssDesignRules({
    "base/tokens.css": ".ad-view { --ad-accent: #746d94; }\n",
    "base/pills.css": ":is(.ad-view, .ad-pill) { --ad-pill-radius: 999px; }\n",
    "base/inline-note.css": ":is(.ad-pill, .ad-cont-badge) { --ad-inline-focus: var(--ad-board-accent, #5e636c); }\n.markdown-source-view.mod-cm6 .ad-view-toggle { opacity: .45; }\n",
  });
  assert.deepEqual(clean, []);

  const leaks = checkCssDesignRules({
    "base/tokens.css": ":root { --ad-accent: #746d94; }\n",
    "base/pills.css": ":root { --ad-pill-radius: 999px; }\n",
    "base/inline-note.css": ":root { --ad-inline-focus: #5e636c; }\nspan { opacity: .5; }\n",
  });
  assert.equal(leaks.filter((e) => e.includes("[no-global-root-pollution]")).length, 3);
  assert.ok(leaks.some((e) => e.includes("[no-unscoped-selector]") && e.includes('Selector "span"')));
});

test("E2E CLI: spawns lint-design.mjs against real repo and clean/mutated temp workspaces", () => {
  const realCli = spawnSync(process.execPath, [SCRIPT_PATH], { cwd: ROOT_DIR, encoding: "utf8" });
  assert.equal(realCli.status, 0, realCli.stderr);
  assert.match(realCli.stdout, /PASS lint-design:/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-design-e2e-"));
  try {
    fs.mkdirSync(path.join(tmp, "src", "styles", "base"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src", "styles", "views"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "src", "styles", "base", "tokens.css"), ".ad-view { --ad-accent: #746d94; }\n");
    fs.writeFileSync(path.join(tmp, "src", "styles", "views", "settings.css"), ".ad-settings { & .ad-row { color: var(--ad-accent); } }\n");
    fs.writeFileSync(path.join(tmp, "src", "view.js"), 'export const ok = (el, c) => { el.style.background = c; };\n');

    const cleanCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", tmp], { encoding: "utf8" });
    assert.equal(cleanCli.status, 0, cleanCli.stderr);
    assert.match(cleanCli.stdout, /PASS lint-design: 2 CSS \+ 1 JS files/);

    // Mutate temp workspace with CSS, JS Object.assign, and unscoped settings violations
    fs.appendFileSync(path.join(tmp, "src", "styles", "views", "settings.css"), "\n.ad-leak { font-family: Inter; }\n");
    fs.appendFileSync(path.join(tmp, "src", "view.js"), 'export const bad = (el) => { Object.assign(el.style, { textTransform: "uppercase" }); };\n');

    const badCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", tmp], { encoding: "utf8" });
    assert.equal(badCli.status, 1);
    assert.match(badCli.stderr, /src\/styles\/views\/settings\.css:3 \[no-unscoped-settings-selector\]/);
    assert.match(badCli.stderr, /src\/styles\/views\/settings\.css:3 \[no-literal-font-family\]/);
    assert.match(badCli.stderr, /src\/view\.js:2 \[no-uppercase-slop\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("all ItemView root classes receive scoped CSS variables in base/tokens.css & base/pills.css", () => {
  const tokensCss = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "base", "tokens.css"), "utf8");
  const pillsCss = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "base", "pills.css"), "utf8");
  for (const cls of [".ad-view", ".ad-review", ".ad-mem-graph", ".ad-memory-board", ".ad-inbox"]) {
    assert.ok(tokensCss.includes(cls), `tokens.css includes ItemView root ${cls}`);
    assert.ok(pillsCss.includes(cls), `pills.css includes ItemView root ${cls}`);
  }
});
