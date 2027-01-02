// Mobile (Obsidian iOS/Android) zero-Node shims for main.js bundle.
// Desktop Obsidian / Electron continues using native `require("<builtin>")` at runtime;
// only when native `require` is unavailable (Obsidian Mobile WebView) do these shims activate.

/** Pure FIPS 180-4 SHA-256 over a Uint8Array, returning a 32-byte Uint8Array. */
export function pureSha256(bytes) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const len = bytes.length;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) W[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

/** Pure FIPS 180-1 SHA-1 over a Uint8Array, returning a 20-byte Uint8Array. */
export function pureSha1(bytes) {
  const H = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const len = bytes.length;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(80);
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) W[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 80; t++) W[t] = rotl(W[t - 3] ^ W[t - 8] ^ W[t - 14] ^ W[t - 16], 1);
    let [a, b, c, d, e] = H;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? ((b & c) | (~b & d)) : t < 40 ? (b ^ c ^ d) : t < 60 ? ((b & c) | (b & d) | (c & d)) : (b ^ c ^ d);
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (rotl(a, 5) + f + e + k + W[t]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

/**
 * Closure-scoped `process` & `Buffer` polyfill injected inside `main.js` CJS wrapper.
 * Intentionally uses `var` (without touching `globalThis`) so desktop globals stay untouched.
 */
export const MOBILE_CLOSURE_BANNER = `var process = typeof globalThis.process !== "undefined" ? globalThis.process : { platform: "mobile", env: {}, versions: {}, cwd: function () { return "/"; } };
var Buffer = typeof globalThis.Buffer !== "undefined" ? globalThis.Buffer : (function () {
  var enc = new TextEncoder(), dec = new TextDecoder();
  class MBuffer extends Uint8Array {
    toString(e) {
      var k = String(e || "utf8").toLowerCase();
      if (k === "hex") { var h = ""; for (var i = 0; i < this.length; i++) h += this[i].toString(16).padStart(2, "0"); return h; }
      if (k === "base64" || k === "base64url") {
        var b = ""; for (var j = 0; j < this.length; j++) b += String.fromCharCode(this[j]);
        var s = btoa(b);
        return k === "base64url" ? s.replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "") : s;
      }
      return dec.decode(this);
    }
    equals(other) {
      if (!other || this.length !== other.length) return false;
      for (var i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
      return true;
    }
  }
  MBuffer.from = function (v, e) {
    if (typeof v === "string") {
      var k = String(e || "utf8").toLowerCase();
      if (k === "hex") {
        var c = v.replace(/[^0-9a-fA-F]/g, ""), o = new MBuffer(c.length >> 1);
        for (var i = 0; i < o.length; i++) o[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16);
        return o;
      }
      if (k === "base64" || k === "base64url") {
        var s = k === "base64url" ? v.replace(/-/g, "+").replace(/_/g, "/") : v;
        var raw = atob(s + "=".repeat((4 - (s.length % 4)) % 4)), out = new MBuffer(raw.length);
        for (var j = 0; j < raw.length; j++) out[j] = raw.charCodeAt(j);
        return out;
      }
      return new MBuffer(enc.encode(v));
    }
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v) || Array.isArray(v)) return new MBuffer(v);
    return new MBuffer(0);
  };
  MBuffer.alloc = function (n, fill) { var o = new MBuffer(n | 0); if (fill) o.fill(typeof fill === "number" ? fill : 0); return o; };
  MBuffer.concat = function (list, total) {
    var n = total != null ? total : list.reduce(function (a, b) { return a + (b ? b.length : 0); }, 0);
    var out = new MBuffer(n), off = 0;
    for (var i = 0; i < list.length && off < n; i++) { var c = list[i]; if (!c) continue; out.set(c.subarray(0, Math.min(c.length, n - off)), off); off += c.length; }
    return out;
  };
  MBuffer.isBuffer = function (x) { return x instanceof MBuffer; };
  MBuffer.byteLength = function (v) { return typeof v === "string" ? enc.encode(v).length : (v && v.byteLength) || 0; };
  return MBuffer;
})();`;

const BUILTINS = [
  "fs",
  "fs/promises",
  "path",
  "os",
  "child_process",
  "crypto",
  "zlib",
  "url",
  "util",
  "http",
  "https",
  "net",
  "module",
  "worker_threads",
  "sqlite",
  "readline",
];

function buildRuntimeModuleSource() {
  return `
${pureSha256.toString()}
${pureSha1.toString()}
function enoent(p) { const e = new Error("ENOENT: " + (p || "")); e.code = "ENOENT"; return e; }
function toBytes(v) {
  if (typeof v === "string") return new TextEncoder().encode(v);
  if (v instanceof Uint8Array) return v;
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return new Uint8Array(0);
}
function normWin32(p) {
  const s = String(p || "").replace(/\\\\/g, "/");
  const uncMatch = /^\\/\\/([^/]+)(?:\\/([^/]+))?(\\/.*)?$/.exec(s);
  if (uncMatch) {
    const root = uncMatch[2] ? "//" + uncMatch[1] + "/" + uncMatch[2] : "//" + uncMatch[1];
    const parts = [];
    for (const seg of (uncMatch[3] || "").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") { if (parts.length) parts.pop(); }
      else parts.push(seg);
    }
    return parts.length ? root + "/" + parts.join("/") : root;
  }
  const drvMatch = /^([A-Za-z]:)(\\/.*)?$/.exec(s);
  if (drvMatch) {
    const parts = [];
    for (const seg of (drvMatch[2] || "").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") { if (parts.length) parts.pop(); }
      else parts.push(seg);
    }
    return drvMatch[1] + "/" + parts.join("/");
  }
  return normPosix(s);
}
function normPosix(p) {
  const s = String(p || "").replace(/\\\\/g, "/");
  const unc = /^\\/\\/[^/]+\\/[^/]+/.test(s);
  const abs = s.startsWith("/");
  const parts = [];
  for (const seg of s.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (parts.length && parts[parts.length - 1] !== "..") parts.pop(); else if (!abs) parts.push(".."); }
    else parts.push(seg);
  }
  return (unc ? "//" : abs ? "/" : "") + parts.join("/") || (abs ? "/" : ".");
}
const posixPath = {
  sep: "/",
  delimiter: ":",
  normalize: normPosix,
  isAbsolute: (p) => String(p || "").startsWith("/") || /^[A-Za-z]:[\\\\/]/.test(String(p || "")),
  join: (...a) => {
    const list = a.filter((x) => x !== undefined && x !== null && x !== "").map(String);
    if (!list.length) return ".";
    const joined = list.join("/");
    return /^\\/\\/[^/]/.test(list[0]) || /^\\\\\\\\[^\\\\]/.test(list[0]) ? normWin32(joined) : normPosix(joined.replace(/^\\/{2,}/, "/"));
  },
  resolve: (...a) => {
    let cur = "/";
    for (const s of a) {
      if (!s) continue;
      const v = String(s);
      cur = posixPath.isAbsolute(v) ? normPosix(v) : normPosix(cur + "/" + v);
    }
    return cur;
  },
  dirname: (p) => { const n = normPosix(p); if (n === "/") return "/"; const i = n.lastIndexOf("/"); return i < 0 ? "." : i === 0 ? "/" : n.slice(0, i); },
  basename: (p, ext) => { const n = normPosix(p).replace(/\\/+$/, ""); const b = n.slice(n.lastIndexOf("/") + 1); return ext && b.endsWith(ext) ? b.slice(0, b.length - ext.length) : b; },
  extname: (p) => { const b = posixPath.basename(p); const i = b.lastIndexOf("."); return i > 0 ? b.slice(i) : ""; },
  relative: (from, to) => {
    const a = normPosix(from).split("/").filter(Boolean), b = normPosix(to).split("/").filter(Boolean);
    let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++;
    return [...Array(a.length - k).fill(".."), ...b.slice(k)].join("/");
  },
  parse: (p) => {
    const dir = posixPath.dirname(p), base = posixPath.basename(p), ext = posixPath.extname(p);
    return { root: String(p || "").startsWith("/") ? "/" : "", dir, base, ext, name: ext ? base.slice(0, base.length - ext.length) : base };
  },
};
const win32Path = {
  ...posixPath,
  sep: "\\\\",
  delimiter: ";",
  normalize: normWin32,
  isAbsolute: (p) => /^(?:[A-Za-z]:[\\\\/]|\\/\\/|\\\\\\\\)/.test(String(p || "")),
  join: (...a) => normWin32(a.filter((x) => x !== undefined && x !== null && x !== "").join("/")),
  resolve: (...a) => {
    let cur = "/";
    for (const s of a) {
      if (!s) continue;
      const v = String(s);
      cur = win32Path.isAbsolute(v) ? normWin32(v) : normWin32(cur + "/" + v);
    }
    return cur;
  },
  dirname: (p) => {
    const n = normWin32(p);
    if (/^[A-Za-z]:\\/$/.test(n) || /^\\/\\/[^/]+\\/[^/]+$/.test(n) || n === "/") return n;
    const i = n.lastIndexOf("/");
    if (i < 0) return ".";
    if (i === 0) return "/";
    if (/^[A-Za-z]:$/.test(n.slice(0, i))) return n.slice(0, i + 1);
    return n.slice(0, i);
  },
};
posixPath.posix = posixPath;
posixPath.win32 = win32Path;
const fsFail = (p) => { throw enoent(p); };
const fspShim = {
  readFile: async (p) => fsFail(p),
  writeFile: async (p) => fsFail(p),
  mkdir: async () => undefined,
  readdir: async () => [],
  stat: async (p) => fsFail(p),
  lstat: async (p) => fsFail(p),
  unlink: async (p) => fsFail(p),
  rename: async (p) => fsFail(p),
  rm: async () => undefined,
  realpath: async (p) => String(p || ""),
  access: async (p) => fsFail(p),
  open: async (p) => fsFail(p),
};
const fsShim = {
  constants: {},
  promises: fspShim,
  existsSync: () => false,
  readdirSync: () => [],
  statSync: (p, opts) => { if (opts && opts.throwIfNoEntry === false) return undefined; throw enoent(p); },
  lstatSync: (p, opts) => { if (opts && opts.throwIfNoEntry === false) return undefined; throw enoent(p); },
  readFileSync: fsFail,
  writeFileSync: fsFail,
  appendFileSync: fsFail,
  mkdirSync: () => undefined,
  unlinkSync: fsFail,
  renameSync: fsFail,
  rmSync: () => undefined,
  accessSync: fsFail,
  realpathSync: Object.assign((p) => String(p || ""), { native: (p) => String(p || "") }),
  stat: (p, done) => done(enoent(p)),
  open: (p, flags, done) => done(enoent(p)),
  read: fsFail,
  close: fsFail,
  openSync: fsFail,
  readSync: () => 0,
  closeSync: () => undefined,
  watch: () => ({ close() {}, on() { return this; } }),
};
const osShim = {
  homedir: () => "",
  tmpdir: () => "",
  platform: () => "mobile",
  hostname: () => "",
  EOL: "\\n",
  arch: () => "arm64",
  type: () => "Mobile",
  userInfo: () => ({ username: "" }),
};
const fillRandomBytes = (b) => {
  try {
    if (globalThis.crypto && globalThis.crypto.getRandomValues) { globalThis.crypto.getRandomValues(b); return; }
  } catch { /* non-secure context or legacy WebView */ }
  for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 256) | 0;
};
const cryptoShim = {
  createHash(alg) {
    const chunks = [];
    const fn = String(alg || "").toLowerCase() === "sha1" ? pureSha1 : pureSha256;
    return {
      update(chunk) { chunks.push(toBytes(chunk)); return this; },
      digest(enc) {
        const len = chunks.reduce((a, b) => a + b.length, 0);
        const merged = new Uint8Array(len);
        let off = 0; for (const c of chunks) { merged.set(c, off); off += c.length; }
        const out = Buffer.from(fn(merged));
        return enc ? out.toString(enc) : out;
      },
    };
  },
  randomUUID() {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
    } catch { /* fallback below */ }
    const b = new Uint8Array(16);
    fillRandomBytes(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
  },
  randomBytes(n) {
    const b = new Uint8Array(n | 0);
    fillRandomBytes(b);
    return Buffer.from(b);
  },
};
const noopChild = (_f, _a, _o, cb) => {
  const fn = typeof _o === "function" ? _o : typeof _a === "function" ? _a : cb;
  if (typeof fn === "function") fn(new Error("Desktop-only child_process unavailable on mobile"));
  return { on() { return this; }, kill() {}, stdout: { on() {} }, stderr: { on() {} } };
};
const cpShim = {
  spawn: noopChild,
  execFile: noopChild,
  execFileSync: () => { throw new Error("Desktop-only child_process unavailable on mobile"); },
  spawnSync: () => ({ status: 1, error: new Error("Desktop-only child_process unavailable on mobile") }),
};
const zlibShim = {
  gunzipSync: () => { throw new Error("zlib sync unavailable on mobile"); },
  inflateRawSync: () => { throw new Error("zlib sync unavailable on mobile"); },
};
const urlShim = {
  pathToFileURL: (p) => ({ href: "file://" + encodeURI(String(p || "")) }),
  fileURLToPath: (u) => String(u || "").replace(/^file:\\/\\//, ""),
};
const utilShim = {
  promisify: (fn) => (...args) => new Promise((res, rej) => fn(...args, (err, val) => (err ? rej(err) : res(val)))),
};
const netStub = { request: () => { throw new Error("Desktop Node http unavailable on mobile"); } };
const modShim = { createRequire: () => () => { throw new Error("Node module unavailable on mobile"); } };
const sqliteShim = { DatabaseSync: function () { throw new Error("Desktop SQLite unavailable on mobile"); } };
const SHIMS = {
  fs: fsShim,
  "fs/promises": fspShim,
  path: posixPath,
  os: osShim,
  child_process: cpShim,
  crypto: cryptoShim,
  zlib: zlibShim,
  url: urlShim,
  util: utilShim,
  http: netStub,
  https: netStub,
  net: { createServer: () => { throw new Error("Desktop net unavailable on mobile"); }, connect: () => { throw new Error("Desktop net unavailable on mobile"); } },
  module: modShim,
  worker_threads: { Worker: function () { throw new Error("worker_threads unavailable on mobile"); }, parentPort: null },
  sqlite: sqliteShim,
  readline: { createInterface: () => ({ [Symbol.asyncIterator]: async function* () {}, close() {} }) },
};
const cache = Object.create(null);
export function getBuiltin(id) {
  if (cache[id]) return cache[id];
  const req = typeof require === "function" ? require : (typeof window !== "undefined" && typeof window.require === "function" ? window.require : null);
  let isMobileObs = typeof globalThis.process === "undefined";
  if (!isMobileObs && req) {
    try {
      const ob = req("obsidian");
      if (ob && ob.Platform && (ob.Platform.isMobile || ob.Platform.isDesktopApp === false)) isMobileObs = true;
    } catch { /* not in obsidian */ }
  }
  if (!isMobileObs && typeof globalThis.app !== "undefined" && globalThis.app && globalThis.app.isMobile) isMobileObs = true;
  if (req && !isMobileObs) {
    try {
      const m = req(id === "sqlite" ? "node:sqlite" : id);
      if (m && (typeof m === "object" || typeof m === "function")) return (cache[id] = m);
    } catch { /* mobile fallback */ }
    try {
      const m = req("node:" + id);
      if (m && (typeof m === "object" || typeof m === "function")) return (cache[id] = m);
    } catch { /* mobile fallback */ }
  }
  return (cache[id] = SHIMS[id]);
}
`;
}

const VIRTUAL_EXPORTS = {
  fs: ["constants", "promises", "existsSync", "readdirSync", "statSync", "lstatSync", "readFileSync", "writeFileSync", "appendFileSync", "mkdirSync", "unlinkSync", "renameSync", "rmSync", "accessSync", "realpathSync", "stat", "open", "read", "close", "openSync", "readSync", "closeSync", "watch"],
  "fs/promises": ["readFile", "writeFile", "mkdir", "readdir", "stat", "lstat", "unlink", "rename", "rm", "realpath", "access", "open"],
  path: ["sep", "delimiter", "normalize", "isAbsolute", "join", "resolve", "dirname", "basename", "extname", "relative", "parse", "posix", "win32"],
  os: ["homedir", "tmpdir", "platform", "hostname", "EOL", "arch", "type", "userInfo"],
  child_process: ["spawn", "execFile", "execFileSync", "spawnSync"],
  crypto: ["createHash", "randomUUID", "randomBytes"],
  zlib: ["gunzipSync", "inflateRawSync"],
  url: ["pathToFileURL", "fileURLToPath"],
  util: ["promisify"],
  http: ["request"],
  https: ["request"],
  net: ["createServer", "connect"],
  module: ["createRequire"],
  worker_threads: ["Worker", "parentPort"],
  sqlite: ["DatabaseSync"],
  readline: ["createInterface"],
};

/** esbuild plugin routing Node built-ins in `main.js` through native `require` first, with mobile fallbacks. */
export function createMobileNodeBridgePlugin() {
  const escaped = BUILTINS.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const filter = new RegExp(`^(?:node:)?(${escaped})$`);
  return {
    name: "mobile-node-bridge",
    setup(build) {
      build.onResolve({ filter: /^ad-mobile-bridge:runtime$/ }, (args) => ({
        path: args.path,
        namespace: "ad-mobile-runtime",
      }));
      build.onResolve({ filter }, (args) => {
        const base = args.path.replace(/^node:/, "");
        return { path: base, namespace: "ad-mobile-builtin" };
      });
      build.onLoad({ filter: /.*/, namespace: "ad-mobile-runtime" }, () => ({
        contents: buildRuntimeModuleSource(),
        loader: "js",
      }));
      build.onLoad({ filter: /.*/, namespace: "ad-mobile-builtin" }, (args) => {
        const names = VIRTUAL_EXPORTS[args.path] || [];
        const lines = [
          `import { getBuiltin } from "ad-mobile-bridge:runtime";`,
          `const mod = getBuiltin(${JSON.stringify(args.path)});`,
          ...names.map((n) => `export const ${n} = mod.${n};`),
          `export default mod;`,
        ];
        return { contents: lines.join("\n"), loader: "js" };
      });
    },
  };
}
