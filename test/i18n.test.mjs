// Consolidated test suite: i18n.test.mjs

// --- merged from i18n.test.mjs ---
{
// Guards the English UI table: no untranslated entries, no duplicate keys
// across fragments, and every t("…") call site has an English string.

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');

test("i18n", async () => {
const root = path.join(import.meta.dirname, '..');
const srcDir = path.join(root, 'src');
const en = (await import('../src/locales/en.js')).default;
const fragments = (await import('../src/locales/en.js')).fragments;

const CJK = /[\u4e00-\u9fff]/;

// 1. every English value is actually English
const untranslated = Object.entries(en).filter(([, v]) => typeof v !== 'string' || !v.trim() || CJK.test(v));
assert.equal(untranslated.length, 0, `untranslated English entries: ${untranslated.map(([k]) => k).join(' | ')}`);

// 2. no key defined twice across fragments
const seen = new Map();
const dupes = [];
for (const [name, table] of Object.entries(fragments)) {
  for (const key of Object.keys(table || {})) {
    if (seen.has(key)) dupes.push(`${key} (${seen.get(key)} + ${name})`);
    else seen.set(key, name);
  }
}
assert.equal(dupes.length, 0, `duplicate keys across fragments: ${dupes.join(' | ')}`);

// 3. every literal key used by t() (and aliased tr()) across src/ has an English string
const callSite = /(?<![\w.$])t\(\s*(["'])((?:[^"'\\\n]|\\.)*?)\1/g;
const aliasCallSite = /(?<![\w.$])tr\(\s*(["'])((?:[^"'\\\n]|\\.)*?)\1/g;
const walkSrcJs = (dir, out = []) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name !== 'locales' && ent.name !== 'context-core') walkSrcJs(abs, out);
    } else if (ent.name.endsWith('.js') && ent.name !== 'i18n.js') {
      out.push(abs);
    }
  }
  return out.sort();
};
const missing = [];
for (const abs of walkSrcJs(srcDir)) {
  const rel = path.relative(srcDir, abs).replace(/\\/g, '/');
  const text = fs.readFileSync(abs, 'utf8');
  for (const match of text.matchAll(callSite)) {
    const key = match[2].replace(/\\(["'])/g, '$1');
    if (!Object.hasOwn(en, key)) missing.push(`${rel}: ${key}`);
  }
  if (/t\s+as\s+tr\b/.test(text)) {
    for (const match of text.matchAll(aliasCallSite)) {
      const key = match[2].replace(/\\(["'])/g, '$1');
      if (!Object.hasOwn(en, key)) missing.push(`${rel} (tr): ${key}`);
    }
  }
}
assert.equal(missing.length, 0, `missing English strings:\n  ${missing.join('\n  ')}`);

// 4. placeholders must match between key and translation
const bad = [];
for (const [key, value] of Object.entries(en)) {
  const a = [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const b = [...String(value).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  if (a !== b) bad.push(`${key} -> ${value}`);
}
assert.equal(bad.length, 0, `placeholder mismatch:\n  ${bad.join('\n  ')}`);

console.log(`PASS i18n table: ${Object.keys(en).length} English strings, no duplicates, no missing call sites`);

// 5. built-in zh-TW table fragments uniqueness, placeholder check & runtime switching, custom packs, fallbacks
const zhTWMod = await import('../src/locales/zh-TW.js');
const zhTW = zhTWMod.default;
const zhTwSeen = new Map();
const zhTwDupes = [];
for (const [name, table] of Object.entries(zhTWMod.fragments || {})) {
  for (const key of Object.keys(table || {})) {
    if (zhTwSeen.has(key)) zhTwDupes.push(`${key} (${zhTwSeen.get(key)} + ${name})`);
    else zhTwSeen.set(key, name);
  }
}
assert.equal(zhTwDupes.length, 0, `duplicate keys across zh-TW fragments: ${zhTwDupes.join(' | ')}`);
const badTw = [];
for (const [key, value] of Object.entries(zhTW)) {
  const a = [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const b = [...String(value).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  if (a !== b) badTw.push(`${key} -> ${value}`);
}
assert.equal(badTw.length, 0, `zh-TW placeholder mismatch:\n  ${badTw.join('\n  ')}`);
assert.ok(Object.keys(zhTW).length > 1500, 'built-in zh-TW table covers UI strings');

const {
  t,
  currentLanguage,
  setLanguage,
  setHostLanguageDetector,
  registerCustomLocales,
  listCustomLocales,
  exportLocaleTemplate,
} = await import('../src/i18n.js');

const prevLang = process.env.AGENT_DECK_LANG;
try {
  delete process.env.AGENT_DECK_LANG;
  registerCustomLocales([]);

  // Built-in zh-TW works out of the box (including zh-HK / zh-Hant normalization)
  setLanguage('zh-TW');
  assert.equal(currentLanguage(), 'zh-TW');
  assert.equal(t('界面语言'), '介面語言');
  assert.equal(t('已建立日志分区，区外笔记保持原样'), '已建立日誌分區，區外筆記保持原樣');
  assert.equal(t('已整理 {count} 个任务', { count: 3 }), '已整理 3 個任務');
  setLanguage('zh-HK');
  assert.equal(currentLanguage(), 'zh-TW');

  // Custom locale packs: can override zh-TW entries or add new languages like ja
  registerCustomLocales([
    { id: 'zh-TW', name: '繁體中文（自訂）', strings: { '界面语言': '顯示語系' } },
    { id: 'ja', name: '日本語', strings: { '界面语言': 'UI言語' } },
    { id: 'en', name: 'Ignored override', strings: { '界面语言': 'WRONG' } },
  ]);
  const packs = listCustomLocales();
  assert.equal(packs.length, 2, 'built-in auto/zh/en cannot be shadowed; zh-TW override and ja are loaded');

  setLanguage('zh-TW');
  assert.equal(t('界面语言'), '顯示語系', 'custom zh-TW pack overrides built-in zh-TW entry');
  assert.equal(t('导出语言模板'), '匯出語言模板', 'non-overridden entry still uses built-in zh-TW');

  setLanguage('ja');
  assert.equal(currentLanguage(), 'ja');
  assert.equal(t('界面语言'), 'UI言語');
  assert.equal(t('导出语言模板'), 'Export language template', 'missing non-zh custom key falls back to English');

  setLanguage('en');
  assert.equal(currentLanguage(), 'en');
  assert.equal(t('界面语言'), 'UI language');

  setLanguage('zh');
  assert.equal(currentLanguage(), 'zh');
  assert.equal(t('界面语言'), '界面语言');

  // Host language detector (wired to Obsidian getLanguage() in src/main.js)
  setLanguage('auto');
  setHostLanguageDetector(() => 'en');
  assert.equal(currentLanguage(), 'en');
  setHostLanguageDetector(() => 'zh-TW');
  assert.equal(currentLanguage(), 'zh-TW');
  setHostLanguageDetector(() => 'zh-cn');
  assert.equal(currentLanguage(), 'zh');
  setHostLanguageDetector(() => 'ja');
  assert.equal(currentLanguage(), 'ja');
  setHostLanguageDetector(() => '');
  assert.equal(currentLanguage(), typeof window !== 'undefined' && window.navigator?.language ? (window.navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en') : 'zh');
  setHostLanguageDetector(null);
  assert.equal(currentLanguage(), 'zh');

  const tpl = JSON.parse(exportLocaleTemplate());
  assert.ok(tpl._meta?.name, 'exported template carries _meta');
  assert.equal(tpl['界面语言'], 'UI language', 'exported template includes full key set');
} finally {
  setHostLanguageDetector(null);
  registerCustomLocales([]);
  setLanguage('auto');
  if (prevLang !== undefined) process.env.AGENT_DECK_LANG = prevLang;
}
console.log(`PASS i18n runtime: built-in zh-TW (${Object.keys(zhTW).length} strings), custom locale packs, fallbacks, and template export`);
});

}

// --- merged from errors-i18n.test.mjs ---
{
// Guards the strings the user actually sees when something goes wrong.
//
// test/i18n.test.mjs only checks t("…") call sites, so a notice, a thrown error
// or a status message written as a bare Chinese literal slips through and shows
// Chinese to an English UI. This walks those call shapes and requires the
// literal to be wrapped in t().

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');

test("errors i18n", async () => {
const root = path.join(import.meta.dirname, "..");
const srcDir = path.join(root, "src");
const CJK = /[\u4e00-\u9fff]/;

// Places where a string is shown to the user rather than written to a note or
// sent to a model. The literal must be the argument of t(…).
const SHAPES = [
  // notice("…") / new Notice("…") — first argument
  { name: "notice", re: /(?<![\w$])(?:notice|Notice)\s*\(\s*/g },
  // throw new Error("…")
  { name: "throw", re: /throw\s+new\s+Error\s*\(\s*/g },
  // this.finish("error", "…") — second argument
  { name: "finish", re: /\bfinish\s*\(\s*["'][a-z]+["']\s*,\s*/g },
  // { error: "…" } / { err: "…" } / message: "…" returned to the caller
  { name: "field", re: /(?<![\w$])(?:error|err|message|reason)\s*:\s*/g },
];

const offenders = [];

function check(file, text) {
  // Blank comments out but keep offsets so the report keeps real line numbers.
  const clean = text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p) => p + " ".repeat(m.length - p.length));

  for (const { name, re } of SHAPES) {
    for (const match of clean.matchAll(re)) {
      const at = match.index + match[0].length;
      const rest = clean.slice(at, at + 400);
      // A literal, not an identifier or a call.
      if (!/^(["'`])/.test(rest)) continue;
      // Inside an open t(…) call is exactly what we want. The window is short
      // on purpose: t(({ … })[state] || "空闲") puts an object in between.
      const head = clean.slice(Math.max(0, match.index - 400), at);
      if (/t\([^)]*$/.test(head)) continue;
      const quote = rest[0];
      const end = rest.indexOf(quote, 1);
      if (end < 0) continue;
      const literal = rest.slice(1, end);
      if (!CJK.test(literal)) continue;
      const line = clean.slice(0, at).split("\n").length;
      offenders.push(`${file}:${line} [${name}] ${literal.slice(0, 60)}`);
    }
  }
}

for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith(".js"))) {
  check(file, fs.readFileSync(path.join(srcDir, file), "utf8"));
}

assert.equal(
  offenders.length,
  0,
  `user-facing Chinese strings that bypass t():\n  ${offenders.join("\n  ")}`,
);

console.log("PASS user-facing strings: every notice, thrown error and status message goes through t()");
});

}

// --- menubar LABEL_KEYS three-way sync ---
{
const { default: test } = await import("node:test");
const { default: assert } = await import("node:assert/strict");
const { default: fs } = await import("node:fs");
const { default: path } = await import("node:path");
const espree = await import("espree");

test("menubar LABEL_KEYS stay in 3-way sync with src/menubar/*.swift and src/locales/en.js", async () => {
  const root = path.join(import.meta.dirname, "..");
  const menubarJs = fs.readFileSync(path.join(root, "src", "menubar.js"), "utf8");
  const ast = espree.parse(menubarJs, { ecmaVersion: "latest", sourceType: "module" });
  const labelKeys = [];
  for (const stmt of ast.body) {
    if (stmt.type !== "VariableDeclaration") continue;
    for (const decl of stmt.declarations) {
      if (decl.id?.type === "Identifier" && decl.id.name === "LABEL_KEYS" && decl.init?.type === "ArrayExpression") {
        for (const el of decl.init.elements) {
          assert.equal(el?.type === "Literal" && typeof el.value === "string", true, "LABEL_KEYS must contain string literals");
          labelKeys.push(el.value);
        }
      }
    }
  }
  assert.ok(labelKeys.length > 0, "failed to extract LABEL_KEYS from src/menubar.js");

  const dupes = labelKeys.filter((k, idx) => labelKeys.indexOf(k) !== idx);
  assert.deepEqual(dupes, [], `duplicate LABEL_KEYS entries: ${dupes.join(", ")}`);

  const en = (await import("../src/locales/en.js")).default;
  const missingEn = labelKeys.filter((k) => !Object.hasOwn(en, k));
  assert.deepEqual(missingEn, [], `LABEL_KEYS missing English translations:\n  ${missingEn.join("\n  ")}`);

  const labelSet = new Set(labelKeys);
  const swiftDir = path.join(root, "src", "menubar");
  const swiftKeys = new Set();
  for (const file of fs.readdirSync(swiftDir).filter((f) => f.endsWith(".swift")).sort()) {
    const text = fs.readFileSync(path.join(swiftDir, file), "utf8");
    for (const m of text.matchAll(/\bL\(\s*"((?:[^"\\]|\\.)*)"/g)) swiftKeys.add(m[1]);
    for (const m of text.matchAll(/\bL\([^"\n]*?\?\s*"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      swiftKeys.add(m[1]);
      swiftKeys.add(m[2]);
    }
    for (const m of text.matchAll(/KeywordStyle\([^)]*?\bkey:\s*"((?:[^"\\]|\\.)*)"/g)) swiftKeys.add(m[1]);
    const nowBarMatch = /struct\s+NowGroupBar\b[\s\S]*?(?=\nstruct\s+|\n*$)/.exec(text);
    if (nowBarMatch) {
      for (const m of nowBarMatch[0].matchAll(/\(\s*"(?:project|status|flat)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) {
        swiftKeys.add(m[1]);
      }
    }
  }
  assert.ok(swiftKeys.size > 0, "failed to extract any Swift L() keys");

  const missingFromLabelKeys = [...swiftKeys].filter((k) => !labelSet.has(k));
  assert.deepEqual(
    missingFromLabelKeys,
    [],
    `Swift menubar keys missing from src/menubar.js LABEL_KEYS:\n  ${missingFromLabelKeys.join("\n  ")}`,
  );
  console.log(`PASS menubar i18n 3-way sync: ${swiftKeys.size} Swift keys, ${labelKeys.length} LABEL_KEYS, all translated in en.js`);
});
}
