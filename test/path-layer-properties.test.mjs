import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { ESLint } from "eslint";
import * as P from "../src/infra/platform.js";
import * as SP from "../src/host/session-paths.js";
import * as PF from "../src/projects/folders.js";
import * as SG from "../src/projects/session-groups.js";
import { isDemoFile } from "../src/data-paths.js";
import { vaultStateKey } from "../src/tracking/local-state-db.js";
import { isPathContainedIn } from "../src/context-core/config.js";
import { publishSharedMemory } from "../src/context-core/shared-memory.js";
import { serializeMemoryFile } from "../src/memory/store.js";
import { MOBILE_CLOSURE_BANNER, createMobileNodeBridgePlugin } from "../scripts/esbuild-mobile-shims.mjs";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { parseFrontmatterBlock } from "../src/core/outline.js";
import { TypedEventBus } from "../src/kernel/event-bus.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

function randomCase(rng, s) {
  return [...s].map((ch) => (/[a-zA-Z]/.test(ch) ? (rng() < 0.5 ? ch.toLowerCase() : ch.toUpperCase()) : ch)).join("");
}

function makeSymlink(target, linkPath, isDir = false) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === "win32" && isDir ? "junction" : (isDir ? "dir" : "file"));
    return true;
  } catch (err) {
    if (process.platform === "win32" && err?.code === "EPERM") return false;
    throw err;
  }
}

function createMockVault(notes = {}) {
  let clock = 1;
  const files = new Map();
  const writes = [];
  const put = (name, text) => {
    const file = files.get(name) || { path: name, basename: path.posix.basename(name, ".md"), extension: "md" };
    file.text = text;
    file.stat = { mtime: clock++, size: text.length };
    files.set(name, file);
    return file;
  };
  for (const [k, v] of Object.entries(notes)) put(k, v);
  const read = async (file) => file.text;
  const metadata = (file) => {
    const { meta } = parseFrontmatterBlock(file.text.split(/\r?\n/));
    return { frontmatter: { ...meta, ...(meta.private === "true" ? { private: true } : {}) } };
  };
  const plugin = {
    settings: {
      projectFolders: { MyApp: path.resolve("/work/myapp").replace(/\\/g, "/") },
      delegate: { excludedDirs: [] },
      manualTaskStates: {},
      ui: { sidebarProjects: { version: 2, folders: [], details: {}, order: {} } },
    },
    jobs: {},
    usage: { meta: new Map() },
    bus: new TypedEventBus(),
    saveSettings: async () => {},
    app: {
      vault: {
        adapter: { insensitive: true },
        configDir: ".obsidian",
        getMarkdownFiles: () => [...files.values()],
        getFiles: () => [...files.values()],
        getAbstractFileByPath: (name) => files.get(name) || null,
        getAbstractFileByPathInsensitive: (name) => {
          const want = String(name || "").toLowerCase();
          for (const [k, v] of files) {
            if (k.toLowerCase() === want) return v;
          }
          return null;
        },
        read,
        cachedRead: read,
        process: async (file, transform) => {
          const next = transform(file.text);
          writes.push(file.path);
          put(file.path, next);
        },
        modify: async (file, text) => {
          writes.push(file.path);
          put(file.path, text);
        },
        create: async (name, text) => {
          writes.push(name);
          return put(name, text);
        },
        createFolder: async () => {},
      },
      metadataCache: {
        getFileCache: metadata,
        getFirstLinkpathDest: () => null,
      },
      workspace: {
        iterateAllLeaves: () => {},
        getLeavesOfType: () => [],
        getLeaf: () => ({ openFile: async () => {} }),
      },
    },
  };
  return { plugin, files, writes, put };
}

test("Theorem P1: Vault-relative safety lattice, idempotence, and CE-3 leading-slash rejection", () => {
  // Fixed CE-3 counterexample witnesses
  for (const bad of ["/etc/passwd", "\\\\server\\share\\x", "/Agent Deck/记忆", "\\Agent Deck\\记忆"]) {
    assert.equal(P.normalizeSafeVaultPath(bad), "", `CE-3 safeVaultPath must reject ${bad}`);
    assert.equal(P.normalizeDataDir(bad), "", `CE-3 dataDir must reject ${bad}`);
  }

  const rng = mulberry32(0x91000001);
  const segPool = [
    "Agent Deck", "记忆", "Projects", "Alpha", "sub-1", "my file",
    ".", "..", ".obsidian", ".hidden", "CON", "PRN.txt", "AUX", "NUL", "COM1", "COM¹", "LPT²",
    "dir.", "dir ", "bad:name", "a*b", "a?b", "a<b", "a>b", "a|b", "a\"b", "a#b", "a[b]", "a^b", "a'b",
  ];

  for (let i = 0; i < 500; i++) {
    const nSegs = randInt(rng, 1, 4);
    const segs = Array.from({ length: nSegs }, () => pick(rng, segPool));
    const sep = rng() < 0.5 ? "/" : "\\";
    const prefix = rng() < 0.2 ? pick(rng, ["/", "\\", "//", "\\\\"]) : "";
    const suffix = rng() < 0.3 ? pick(rng, ["/", "\\", "//"]) : "";
    const raw = prefix + segs.join(sep) + suffix;

    const nv = P.normalizeVaultPath(raw);
    const nd = P.normalizeDataDir(raw);
    const ns = P.normalizeSafeVaultPath(raw);

    // Idempotence
    assert.equal(P.normalizeVaultPath(nv), nv, `normalizeVaultPath not idempotent: ${raw}`);
    if (nd) assert.equal(P.normalizeDataDir(nd), nd, `normalizeDataDir not idempotent: ${raw}`);
    if (ns) assert.equal(P.normalizeSafeVaultPath(ns), ns, `normalizeSafeVaultPath not idempotent: ${raw}`);

    // Lattice inclusion: valid dataDir => identical valid safeVaultPath
    if (nd) assert.equal(ns, nd, `lattice violated for ${raw}: dataDir=${nd}, safe=${ns}`);

    // Safety invariants on accepted outputs
    if (ns) {
      assert.ok(!/^[\\/]/.test(raw.trim()), `accepted leading slash: ${raw}`);
      for (const part of ns.split("/")) {
        assert.ok(part && part !== "." && part !== ".." && !part.startsWith("."), `bad seg in ${ns}`);
        assert.equal(P.guardWinReservedFilename(part), part, `reserved seg in ${ns}`);
        assert.ok(!/[<>:"|?*]/.test(part), `illegal char in ${ns}`);
        assert.equal(P.stripControlChars(part), part, `ctrl char in ${ns}`);
      }
    }
    if (rng() < 0.25) {
      const demo = `功能示例-1.27.2${pick(rng, ["", "/", "\\"])}extra.md`;
      assert.equal(isDemoFile(demo), !demo.includes("/") && !demo.includes("\\"), `isDemoFile: ${demo}`);
    }
  }
});

test("Theorem P2: OS path canonicalization, representation homomorphism, and CE-4/CE-9 rejection", () => {
  // Fixed CE-4 & CE-9 witnesses
  const baseKey = P.pathKey("C:\\Work\\Repo", "darwin");
  for (const variant of ["file:///C:/Work/Repo", "/C:/Work/Repo", "file:///C:/Work/Repo/", "\\\\?\\C:\\Work\\Repo", "//?/C:/Work/Repo"]) {
    assert.equal(P.pathKey(variant, "darwin"), baseKey, `CE-4 pathKey mismatch for ${variant}`);
  }
  for (const bad of ["C:foo\\bar", "\\\\server", "//server", "//./share", "//../share", "//server/..", "//server/."]) {
    assert.equal(P.pathKey(bad, "darwin"), "", `CE-4 pathKey must reject ${bad}`);
    assert.equal(P.pathKey(bad, "win32"), "", `CE-4 win32 pathKey must reject ${bad}`);
    assert.equal(P.resolveVaultRoot(bad, "win32"), "", `CE-9 resolveVaultRoot must reject ${bad}`);
    assert.equal(P.resolveVaultRoot(bad, "darwin"), "", `CE-9 resolveVaultRoot(darwin) must reject ${bad}`);
  }

  // Extended UNC mixed-slash consistency
  assert.equal(P.normalizeFsPath("\\\\?\\UNC\\Srv\\Share\\Dir", { uncStyle: "posix" }), "//Srv/Share/Dir");
  assert.equal(P.normalizeFsPath("//?/UNC/Srv/Share/Dir", { uncStyle: "native" }), "\\\\Srv\\Share\\Dir");

  const rng = mulberry32(0x92000002);
  const segWords = ["Work", "Repo", "中文 目录", "Proj 100%", "Alpha", "Sub"];

  const mutateRepr = (canon, isUnc) => {
    let s = canon;
    if (rng() < 0.5) s = randomCase(rng, s);
    const sepMode = rng();
    if (sepMode < 0.45) s = s.replace(/\//g, "\\");
    else if (sepMode < 0.75) {
      const lead = isUnc ? (rng() < 0.5 ? "//" : "\\\\") : "";
      const body = isUnc ? s.slice(2) : s;
      s = lead + [...body].map((ch) => ((ch === "/" || ch === "\\") ? (rng() < 0.5 ? "/" : "\\") : ch)).join("");
    }
    if (rng() < 0.4) {
      const parts = s.split(/[\\/]/);
      const last = parts.pop();
      parts.push(".", "tmp", "..", last);
      s = parts.join(rng() < 0.5 ? "/" : "\\");
    }
    if (rng() < 0.5) s += pick(rng, ["/", "\\", "//"]);
    const prefixMode = rng();
    if (isUnc) {
      const body = s.replace(/^[\\/]{2}/, "");
      if (prefixMode < 0.25) s = `\\\\?\\UNC\\${body.replace(/\//g, "\\")}`;
      else if (prefixMode < 0.45) s = `//?/UNC/${body.replace(/\\/g, "/")}`;
      else if (prefixMode < 0.65) {
        const [host, ...rest] = body.split(/[\\/]+/);
        s = `file://${host}/${rest.map(encodeURIComponent).join("/")}`;
      }
    } else {
      if (prefixMode < 0.2) s = `\\\\?\\${s.replace(/\//g, "\\")}`;
      else if (prefixMode < 0.35) s = `//?/${s.replace(/\\/g, "/")}`;
      else if (prefixMode < 0.55) s = `/${s.replace(/\\/g, "/")}`;
      else if (prefixMode < 0.75) s = `file:///${s.replace(/\\/g, "/").split("/").map((seg, idx) => (idx === 0 ? seg : encodeURIComponent(seg))).join("/")}`;
    }
    return s;
  };

  for (let i = 0; i < 400; i++) {
    const isUnc = rng() < 0.45;
    const depth = randInt(rng, 1, 3);
    const segs = Array.from({ length: depth }, () => pick(rng, segWords));
    const canon = isUnc ? `//filesrv/Share/${segs.join("/")}` : `${pick(rng, ["C", "D", "E"])}:/${segs.join("/")}`;
    const v1 = mutateRepr(canon, isUnc);
    const v2 = mutateRepr(canon, isUnc);
    const kCanon = P.pathKey(canon, "darwin");

    assert.equal(P.pathKey(v1, "darwin"), kCanon, `pathKey homomorphic fail: ${v1} vs ${canon}`);
    assert.equal(P.pathKey(v2, "darwin"), kCanon, `pathKey homomorphic fail: ${v2} vs ${canon}`);
    assert.equal(P.pathKey(v1, "win32"), kCanon, `win32 pathKey mismatch: ${v1} vs ${canon}`);

    // Idempotence of normalizers
    const nFs = P.normalizeFsPath(v1, { uncStyle: "posix" });
    assert.equal(P.normalizeFsPath(nFs, { uncStyle: "posix" }), nFs);
    const nWin = P.toWinNativePath(v1, "win32");
    assert.equal(P.toWinNativePath(nWin, "win32"), nWin);
    const nPf = P.normalizeProjectFolder(v1);
    assert.equal(P.normalizeProjectFolder(nPf), nPf);
    assert.equal(P.pathKey(nPf, "darwin"), kCanon, `normalizeProjectFolder key drift: ${v1} -> ${nPf}`);
  }

  // Bidirectional cross-platform homomorphism: POSIX absolute paths on win32 stay POSIX without drive prefix.
  const posixRoots = ["/Users/Alice", "/private/tmp", "/private/var/folders/ab/cd/T", "/home/dev"];
  for (let i = 0; i < 200; i++) {
    const root = pick(rng, posixRoots);
    const depth = randInt(rng, 1, 3);
    const segs = Array.from({ length: depth }, () => pick(rng, segWords));
    const canon = `${root}/${segs.join("/")}`;
    const variant = `/${canon.slice(1).replace(/\//g, () => (rng() < 0.25 ? "//" : "/"))}${rng() < 0.5 ? "/" : ""}`;
    const kDarwin = P.pathKey(canon, "darwin");
    const kWin = P.pathKey(variant, "win32");
    assert.equal(kWin, kDarwin, `POSIX pathKey drifted under win32: ${variant} -> ${kWin} vs ${kDarwin}`);
    assert.equal(/^[a-z]:/i.test(kWin), false, `POSIX pathKey gained drive prefix on win32: ${kWin}`);
    if (root.startsWith("/private/tmp") || root.startsWith("/private/var/folders")) {
      const canonKey = PF.canonicalSidebarProjectKey(`path:${variant}`);
      assert.equal(P.isTempPath(canonKey.slice(5)), true, `temp tombstone lost isTempPath after canonicalization: ${canonKey}`);
    }
  }
  assert.equal(P.resolveVaultRoot("/Users/a/vault/", "darwin"), "/Users/a/vault");
  assert.equal(vaultStateKey("/Users/a/vault/", "darwin"), vaultStateKey("/Users/a/vault", "darwin"));
});

test("Theorem P3: sameFolder equivalence laws, CE-8 symlink leaf, and root projection hygiene (CE-10)", () => {
  // Fixed CE-10 witnesses
  for (const [input, expected] of [
    ["C:\\Work\\..\\file.txt", ""],
    ["\\\\server\\share\\sub\\..\\file.txt", ""],
    ["//./share/sub/file.txt", ""],
    ["//server/../sub/file.txt", ""],
  ]) {
    assert.equal(SP.inferWorkspaceRoot(input), expected, `CE-10 inferWorkspaceRoot(${input})`);
  }
  assert.ok(!SP.inferWorkspaceRoot("C:\\Work\\Sub\\..\\Repo\\index.js").includes(".."));

  // Fixed CE-8 witness: sameFolder across symlinked ancestor when leaf does not exist yet
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ad-p3-sym-"));
  try {
    const real = path.join(tmpBase, "real");
    const link = path.join(tmpBase, "link");
    fs.mkdirSync(real, { recursive: true });
    if (makeSymlink(real, link, true)) {
      assert.equal(P.sameFolder(path.join(real, "future-project"), path.join(link, "future-project")), true);
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  // Relative path must not match process.cwd() inside isTempPath
  assert.equal(P.isTempPath("relative/non-temp-folder"), false);

  const rng = mulberry32(0x93000003);
  const dirs = ["Work", "Apps", "Docs", "Sub"];
  for (let i = 0; i < 400; i++) {
    const isUnc = rng() < 0.4;
    const depth = randInt(rng, 1, 3);
    const segs = Array.from({ length: depth }, () => pick(rng, dirs));
    const base = isUnc ? `//nas/Share/${segs.join("/")}` : `${pick(rng, ["C", "D"])}:/${segs.join("/")}`;
    const vA = base;
    const vB = randomCase(rng, base).replace(/\//g, "\\") + "\\";
    const vC = isUnc ? `\\\\?\\UNC\\${base.slice(2).replace(/\//g, "\\")}` : `file:///${base}`;

    assert.equal(P.sameFolder(vA, vA), true, `reflexivity: ${vA}`);
    assert.equal(P.sameFolder(vA, vB), P.sameFolder(vB, vA), `symmetry: ${vA} / ${vB}`);
    assert.equal(P.sameFolder(vA, vB), true);
    assert.equal(P.sameFolder(vB, vC), true);
    assert.equal(P.sameFolder(vA, vC), true, `transitivity: ${vA} / ${vB} / ${vC}`);
  }

  for (let i = 0; i < 300; i++) {
    const raw = pick(rng, [
      `${pick(rng, ["C", "D"])}:\\${pick(rng, dirs)}\\..\\file.txt`,
      `${pick(rng, ["C", "D"])}:\\${pick(rng, dirs)}\\Sub\\..\\Repo\\index.js`,
      `${pick(rng, ["C", "D"])}:rel\\path`,
      `\\\\srv\\share\\${pick(rng, dirs)}\\..\\file.txt`,
      `\\\\srv\\share\\${pick(rng, dirs)}\\Repo\\main.js`,
      `\\\\srv`,
      `//./share/a`,
      `file:///C:/${pick(rng, dirs)}/Repo`,
    ]);
    const ws = SP.inferWorkspaceRoot(raw);
    const root = SP.normalizeProjectRoot(raw);
    for (const out of [ws, root]) {
      if (!out) continue;
      assert.ok(!/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(out), `emitted .. segment: ${raw} -> ${out}`);
      assert.ok(!/^[a-z]:(?![\\/])/i.test(out), `emitted drive-relative: ${raw} -> ${out}`);
      assert.ok(!/^[a-z]:[\\/]*$/i.test(out), `emitted bare drive: ${raw} -> ${out}`);
      const norm = out.replace(/\\/g, "/");
      if (norm.startsWith("//")) {
        assert.match(norm, /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+\/.+/, `emitted bare/invalid UNC: ${raw} -> ${out}`);
      }
    }
    if (root && !raw.includes(".claude/worktrees")) {
      assert.equal(P.pathKey(root, "darwin"), P.pathKey(P.normalizeProjectFolder(raw), "darwin"));
    }
  }
});

test("Theorem P4: Containment order axioms, CE-5 disjointness, and CE-1/CE-2 symlink fail-closed", () => {
  // Fixed CE-5 witnesses
  assert.equal(isPathContainedIn("/server", "\\\\server"), false);
  assert.equal(isPathContainedIn("/", "C:/foo"), false);
  assert.equal(isPathContainedIn("C:/", "C:/foo"), true);
  assert.equal(isPathContainedIn("\\\\server\\share\\sub", "\\\\server\\share\\sub\\.."), false);
  assert.equal(isPathContainedIn("\\\\server\\share", "\\\\server\\share\\.."), true); // share root clamps .. on Win32
  assert.equal(isPathContainedIn("C:/Vault", "C:/Vault/.."), false);
  assert.equal(isPathContainedIn("\\\\SERVER\\Share", "\\\\server\\share\\sub", { caseInsensitive: false }), true);

  const rng = mulberry32(0x94000004);
  const segs = ["vault", "vault2", "sub", "notes", "archive", "a", "b"];
  for (let i = 0; i < 400; i++) {
    const mode = rng();
    const mk = (parts) => {
      if (mode < 0.35) return `C:/${parts.join("/")}`;
      if (mode < 0.65) return `//srv/share/${parts.join("/")}`;
      return `/${parts.join("/")}`;
    };
    const rootParts = Array.from({ length: randInt(rng, 1, 2) }, () => pick(rng, segs));
    const subParts = [...rootParts, pick(rng, segs)];
    const deepParts = [...subParts, pick(rng, segs)];
    const r = mk(rootParts);
    const s = mk(subParts);
    const d = mk(deepParts);
    const sibling = mk([...rootParts.slice(0, -1), `${rootParts.at(-1)}-other`]);

    // Reflexivity / irreflexivity
    assert.equal(P.isPathInsideDir(r, r, { allowSame: false }), false);
    assert.equal(P.isPathInsideDir(r, r, { allowSame: true }), true);
    assert.equal(isPathContainedIn(r, r), true);

    // Transitivity & antisymmetry
    assert.equal(P.isPathInsideDir(s, r), true);
    assert.equal(P.isPathInsideDir(d, s), true);
    assert.equal(P.isPathInsideDir(d, r), true);
    assert.equal(P.isPathInsideDir(r, s), false);
    assert.equal(isPathContainedIn(r, d), true);
    assert.equal(isPathContainedIn(d, r), false);

    // Sibling prefix & parent traversal anti-escape
    assert.equal(isPathContainedIn(r, sibling), false);
    assert.equal(P.isPathInsideDir(sibling, r), false);
    assert.equal(isPathContainedIn(r, `${r}/../escape`), false);
    assert.equal(P.isPathInsideDir(`${r}/../escape`, r), false);

    // Cross-namespace disjointness
    assert.equal(isPathContainedIn(`C:/${rootParts.join("/")}`, `/${subParts.join("/")}`), false);
    assert.equal(P.isPathInsideDir(`C:/${rootParts.join("/")}`, `/${subParts.join("/")}`), false);
  }

  // Real-FS CE-1 (relative dangling symlink inside symlinked dir) & CE-2 (41-hop chain & cycle)
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ad-p4-sym-"));
  try {
    const vault = path.join(tmpBase, "vault");
    const outsideDeep = path.join(tmpBase, "outside", "deep", "dir");
    const outsidePlain = path.join(tmpBase, "outside-plain");
    fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
    fs.mkdirSync(outsideDeep, { recursive: true });
    fs.mkdirSync(outsidePlain, { recursive: true });

    // CE-1
    if (makeSymlink(outsideDeep, path.join(vault, "sub"), true)
      && makeSymlink("../secret-missing", path.join(outsideDeep, "link"), false)) {
      const target = path.join(vault, "sub", "link");
      assert.equal(P.isPathInsideDir(target, vault), false, "CE-1 relative dangling symlink must escape");
      assert.equal(isPathContainedIn(P.realPathSafe(vault), P.resolveNearestRealPath(target)), false);
    }

    // CE-2: 41-hop chain & 2-node loop must fail closed ("")
    const outsideMissing = path.join(tmpBase, "outside-missing");
    if (makeSymlink(outsideMissing, path.join(vault, "h41"), false)) {
      let ok = true;
      for (let i = 40; i >= 0; i--) {
        ok = ok && makeSymlink(path.join(vault, `h${i + 1}`), path.join(vault, `h${i}`), false);
      }
      if (ok) {
        assert.equal(P.resolveNearestRealPath(path.join(vault, "h0")), "", "CE-2 >40 hop chain must fail closed");
        assert.equal(P.isPathInsideDir(path.join(vault, "h0"), vault), false);
      }
    }
    if (makeSymlink(path.join(vault, "loopB"), path.join(vault, "loopA"), false)
      && makeSymlink(path.join(vault, "loopA"), path.join(vault, "loopB"), false)) {
      assert.equal(P.resolveNearestRealPath(path.join(vault, "loopA")), "", "symlink loop must fail closed");
      assert.equal(P.isPathInsideDir(path.join(vault, "loopA"), vault), false);
      // publishSharedMemory externalDir must also fail closed on unresolved symlink loop
      fs.writeFileSync(
        path.join(vault, "Agent Deck", "记忆", "m1.md"),
        serializeMemoryFile({ id: "m1", kind: "lesson", text: "safe", scope: "shared", verified: true }),
        "utf8",
      );
      assert.throws(() => publishSharedMemory(vault, { externalDir: path.join(vault, "loopA") }));
    }

    // 25 seeded random symlink topologies inside tmpBase
    for (let t = 0; t < 25; t++) {
      const top = path.join(tmpBase, `topo-${t}`);
      const v = path.join(top, "v");
      const ext = path.join(top, "ext");
      fs.mkdirSync(v, { recursive: true });
      fs.mkdirSync(ext, { recursive: true });
      const hops = randInt(rng, 1, 5);
      const escape = rng() < 0.7;
      let prev = escape ? path.join(ext, "missing-leaf") : path.join(v, "inside-missing");
      let ok = true;
      for (let h = 0; h < hops; h++) {
        const cur = path.join(v, `s${h}`);
        ok = ok && makeSymlink(prev, cur, false);
        prev = cur;
      }
      if (!ok) continue;
      const got = P.isPathInsideDir(prev, v);
      assert.equal(got, !escape, `topo-${t} escape=${escape} hops=${hops} got=${got}`);
    }
    assert.deepEqual(fs.readdirSync(outsidePlain), []);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("Theorem P5: Desktop Node <-> Obsidian Mobile shim homomorphism (CE-6)", async () => {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export * as P from "./src/infra/platform.js";
        export { stat, open, read, close } from "node:fs";
        export * as PF from "./src/projects/folders.js";
        export { isPathContainedIn } from "./src/context-core/config.js";
      `,
      resolveDir: ROOT,
      sourcefile: "p5-mobile-entry.js",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "es2020",
    banner: { js: MOBILE_CLOSURE_BANNER },
    plugins: [createMobileNodeBridgePlugin()],
  });
  const mod = { exports: {} };
  new Function("exports", "require", "module", "process", "Buffer", built.outputFiles[0].text)(
    mod.exports,
    () => { throw new Error("no node on mobile"); },
    mod,
    undefined,
    undefined,
  );
  const { P: MP, PF: MPF, isPathContainedIn: mContained } = mod.exports;

  const { stat, open, read, close } = mod.exports;
  const missing = { code: "ENOENT" };
  const samplePath = "/sessions/mobile.jsonl";
  await assert.rejects(new Promise((_, reject) => stat(samplePath, reject)), missing);
  await assert.rejects(new Promise((_, reject) => open(samplePath, "r", reject)), missing);
  assert.throws(() => read(1, new Uint8Array(1), 0, 1, 0, () => {}), missing);
  assert.throws(() => close(1, () => {}), missing);

  // Fixed CE-6 witness
  assert.equal(MP.isPathInsideDir("/work/app", "/work/app", { allowSame: false }), false);
  assert.equal(MP.isPathInsideDir("/work/app", "/work/app", { allowSame: true }), true);

  const rng = mulberry32(0x95000005);
  const segs = ["Work", "Repo", "Sub", "Demo", "Vault", "Notes"];
  for (let i = 0; i < 300; i++) {
    const kind = rng();
    let sample;
    if (kind < 0.35) {
      sample = `${pick(rng, ["C", "D"])}:\\${pick(rng, segs)}\\${pick(rng, segs)}${rng() < 0.3 ? "\\..\\.." : ""}`;
    } else if (kind < 0.7) {
      sample = `\\\\Server\\Share\\${pick(rng, segs)}${rng() < 0.3 ? "\\a\\..\\..\\b" : ""}`;
    } else if (kind < 0.9) {
      sample = `/${pick(rng, segs)}/${pick(rng, segs)}`;
    } else {
      sample = pick(rng, ["C:rel\\path", "\\\\server", "//./share", "\\\\?\\UNC\\Srv\\Share\\App"]);
    }
    const dk = P.pathKey(sample, "darwin");
    const wk = P.pathKey(sample, "win32");
    const mk = MP.pathKey(sample, "mobile");
    if (!/^\/[^/]/.test(sample)) {
      assert.equal(wk, dk, `win32 vs darwin pathKey parity mismatch for ${sample}`);
      assert.equal(mk, dk, `mobile vs darwin pathKey parity mismatch for ${sample}`);
    } else {
      assert.equal(wk, dk, `POSIX win32 vs darwin pathKey parity mismatch for ${sample}`);
      assert.equal(mk, wk, `POSIX mobile vs win32 pathKey parity mismatch for ${sample}`);
    }
    if (!/^\/[^/]/.test(sample) || process.platform !== "win32") {
      assert.equal(MPF.sidebarProjectKey({ cwd: sample }), PF.sidebarProjectKey({ cwd: sample }), `sidebarProjectKey parity for ${sample}`);
      assert.equal(
        MPF.canonicalSidebarProjectKey(`path:${sample}`),
        PF.canonicalSidebarProjectKey(`path:${sample}`),
        `canonicalSidebarProjectKey parity for ${sample}`,
      );

      const details = { [PF.sidebarProjectKey({ cwd: sample })]: { remark: "ok" } };
      assert.equal(
        MPF.readSidebarProjectDetail(`path:${sample}`, { cwd: sample }, details)?.remark,
        PF.readSidebarProjectDetail(`path:${sample}`, { cwd: sample }, details)?.remark,
      );
    }

    const child = sample.endsWith("/") || sample.endsWith("\\") ? `${sample}sub` : `${sample}/sub`;
    assert.equal(
      MP.isPathInsideDir(sample, sample, { allowSame: false }),
      P.isPathInsideDir(sample, sample, { allowSame: false }),
    );
    assert.equal(mContained(sample, child, { caseInsensitive: false }), isPathContainedIn(sample, child, { caseInsensitive: false }));
  }
});

test("Theorem P6: Sidebar details CRUD alias purge (CE-7), journal link non-overlap, and tree deduplication", () => {
  // Fixed CE-7 witness: delete(null) removes ALL legacy aliases
  const ce7 = {
    "path:D:\\Work\\App": { remark: "old1", hidden: "App" },
    "path:D:/Work/App/": { remark: "old2", hidden: "App" },
  };
  PF.patchSidebarProjectDetail(ce7, "path:d:/work/app", { cwd: "d:/work/app" }, null);
  assert.deepEqual(Object.keys(ce7), [], "CE-7 patchSidebarProjectDetail(null) must purge all aliases");

  const rng = mulberry32(0x96000006);
  for (let i = 0; i < 250; i++) {
    const base = `D:/Work/Proj${i % 20}`;
    const aliases = [
      `path:${base}`,
      `path:${base.replace(/\//g, "\\")}`,
      `path:${base.toLowerCase()}/`,
      `path:${randomCase(rng, base)}\\`,
    ];
    const details = {};
    for (const a of aliases) details[a] = { remark: a, pinned: rng() < 0.5 };
    const op = pick(rng, ["patch", "fn", "delNull", "delFn"]);
    const target = pick(rng, aliases);
    if (op === "patch") PF.patchSidebarProjectDetail(details, target, { cwd: base }, { remark: "new" });
    else if (op === "fn") PF.patchSidebarProjectDetail(details, target, { cwd: base }, (prev) => ({ ...prev, remark: "fn" }));
    else if (op === "delNull") PF.patchSidebarProjectDetail(details, target, { cwd: base }, null);
    else PF.patchSidebarProjectDetail(details, target, { cwd: base }, () => null);

    const canon = PF.canonicalSidebarProjectKey(target);
    const matchingKeys = Object.keys(details).filter((k) => PF.canonicalSidebarProjectKey(k) === canon);
    if (op === "delNull" || op === "delFn") {
      assert.deepEqual(matchingKeys, [], `zombie alias left after ${op}: ${matchingKeys}`);
      assert.equal(PF.readSidebarProjectDetail(pick(rng, aliases), { cwd: base }, details), null);
    } else {
      assert.deepEqual(matchingKeys, [canon], `duplicate keys left after ${op}: ${matchingKeys}`);
      const wantRemark = op === "patch" ? "new" : "fn";
      for (const a of aliases) {
        assert.equal(PF.readSidebarProjectDetail(a, { cwd: base }, details)?.remark, wantRemark);
      }
    }
  }

  // Journal link representation invariance & project tree deduplication
  for (let i = 0; i < 200; i++) {
    const primary = `${pick(rng, ["C", "D"])}:/work/primary${i}`;
    const secondary = `${pick(rng, ["C", "D"])}:/work/secondary${i}`;
    const pVar = randomCase(rng, primary).replace(/\//g, pick(rng, ["/", "\\"])) + pick(rng, ["", "/"]);
    const sVar = randomCase(rng, secondary).replace(/\//g, pick(rng, ["/", "\\"])) + pick(rng, ["", "/"]);
    const settings = {
      projectFolders: { Alpha: primary },
      ui: {
        sidebarProjects: {
          details: {},
          journalLinks: [{ name: "Alpha", path: pVar, source: sVar }],
          order: { 7: [`path:${pVar}`] },
        },
      },
    };
    assert.equal(PF.canLinkJournalFolder(settings, settings.ui.sidebarProjects.journalLinks[0]), true);
    const resolver = PF.journalFolderResolver(settings);
    assert.equal(resolver({ cwd: `${sVar}/sub` })?.name, "Alpha");
    // Hide under differently cased key => link must suspend
    PF.patchSidebarProjectDetail(settings.ui.sidebarProjects.details, `path:${pVar}`, { cwd: pVar }, { hidden: "Alpha" });
    assert.equal(PF.canLinkJournalFolder(settings, settings.ui.sidebarProjects.journalLinks[0]), false);
    assert.equal(PF.journalFolderResolver(settings)({ cwd: sVar }), null);
  }

  // Tree deduplication for tilde vs expanded home & dropping bare drive root
  const expanded = path.join(os.homedir(), "Projects", "DemoPbt");
  const rows = SG.buildProjectFolderTree(
    [{ sid: "p6-s1", agent: "codex", cwd: expanded, state: "idle", lastAt: Date.now() }],
    [],
    { projectFolders: { DemoPbt: "~/Projects/DemoPbt", BadDrive: "C:\\", BadUnc: "\\\\srv" } },
  );
  assert.equal(rows.filter((r) => r.name === "DemoPbt").length, 1);
  assert.equal(rows.some((r) => r.name === "BadDrive" || r.name === "BadUnc"), false);
});

test("Theorem P7: Case-insensitive vault privacy supremacy across randomized case permutations", async () => {
  const { ProjectTaskIndex } = await loadPluginBundle('export { ProjectTaskIndex } from "./src/projects/task-index.js";');
  const rng = mulberry32(0x97000007);
  const basePrivate = "Projects/SecretApp.md";
  const basePublic = "Projects/PublicApp.md";
  const { plugin, files, writes } = createMockVault({
    [basePrivate]: "---\nprivate: true\n---\n# Secret\n",
    [basePublic]: "# Public\n",
  });
  const index = new ProjectTaskIndex(plugin);
  try {
    for (let i = 0; i < 100; i++) {
      const privCand = randomCase(rng, basePrivate);
      const pubCand = randomCase(rng, basePublic);
      const proj = { id: "myapp", name: "MyApp", cwd: path.resolve("/work/myapp").replace(/\\/g, "/"), notePath: privCand };
      await assert.rejects(() => index.bindProjectNote(proj, privCand), /私密/);
      await assert.rejects(() => index.createProjectNote(proj, { path: privCand }), /私密/);
      await assert.rejects(() => index.createProjectLog(proj, { title: "Log" }), /私密|关联/);
      const todoAdded = await index.addTodo(proj, "should-not-hit-private", { target: "project" });
      assert.equal(todoAdded, false);
      assert.equal(writes.length, 0, `trial ${i} wrote to private vault note via ${privCand}`);
      assert.equal(files.size, 2, `trial ${i} created shadow file via ${privCand}`);

      if (i < 15) {
        const bound = await index.bindProjectNote(proj, pubCand);
        assert.equal(bound.path, basePublic, `must bind canonical casing instead of ${pubCand}`);
      }
    }
  } finally {
    index.dispose();
  }
});

test("Theorem P8: ESLint path & sidebar details static guard soundness and completeness", async () => {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: path.join(ROOT, "eslint.config.mjs"),
  });
  const lint = async (code, relPath) => (await eslint.lintText(code, { filePath: path.join(ROOT, relPath) })).flatMap((r) => r.messages);

  const rng = mulberry32(0x98000008);
  const files = ["src/ui/sidebar/view-projects.js", "src/projects/session-groups.js", "src/context-core/config.js", "src/context-core/shared-memory.js"];
  const detailsFiles = ["src/ui/sidebar/view-projects.js", "src/projects/session-groups.js"];
  const fns = ["normalizeProjectFolder", "normalizeProjectRoot", "normalizeFsPath"];
  const badDetailsForms = [
    (k) => `sp.details[${k}]`,
    (k) => `sp?.details?.[${k}]`,
    (k) => `(sp.details || {})[${k}]`,
    (k) => `(sp.details ?? {})[${k}]`,
    (k) => `details[${k}]`,
    (k) => `(details || {})[${k}]`,
  ];

  for (let i = 0; i < 100; i++) {
    const file = pick(rng, files);
    const detFile = pick(rng, detailsFiles);
    const keyExpr = pick(rng, ["k", "id", "`path:${a}`"]);
    const form = pick(rng, badDetailsForms);
    const detMsgs = await lint(`export const f = (sp, details, k, id, a) => ${form(keyExpr)};\n`, detFile);
    assert.ok(detMsgs.some((m) => m.ruleId === "no-restricted-syntax"), `missed details violation in ${detFile}: ${form(keyExpr)}`);

    const fn = pick(rng, fns);
    const op = pick(rng, ["===", "!=="]);
    const eqCode = rng() < 0.5
      ? `export const f = (${fn}, a, b) => ${fn}(a) ${op} b;\n`
      : `export const f = (${fn}, a, b) => a ${op} ${fn}(b);\n`;
    const eqMsgs = await lint(eqCode, file);
    assert.ok(eqMsgs.some((m) => m.ruleId === "no-restricted-syntax"), `missed path eq violation in ${file}: ${eqCode}`);

    // Clean controls must stay allowed
    if (i < 20) {
      const okNum = await lint("export const f = (ev) => ev.target.details[0];\n", file);
      assert.equal(okNum.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);
      const okLit = await lint(`export const f = (${fn}, a) => ${fn}(a) ${op} "";\n`, file);
      assert.equal(okLit.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);
      const okAllow = await lint("export const f = (details, k) => details[k];\n", "src/projects/folders.js");
      assert.equal(okAllow.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);
    }
  }
});
