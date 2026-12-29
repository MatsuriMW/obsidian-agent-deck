import { parseModuleAst, propertyName, walkAst } from "./ast-primitives.mjs";

export function checkTestRegistry(testFiles, runnerSource) {
  const errors = [];
  const ast = parseModuleAst(runnerSource);
  const registered = new Set();
  const duplicates = new Set();
  walkAst(ast, (node) => {
    if (
      node.type === "VariableDeclarator"
      && node.id?.type === "Identifier"
      && (node.id.name === "nodeTestBatches" || node.id.name === "standaloneTests")
      && node.init?.type === "ArrayExpression"
    ) {
      walkAst(node.init, (inner) => {
        if (inner.type === "Literal" && typeof inner.value === "string" && inner.value.endsWith(".test.mjs")) {
          if (registered.has(inner.value)) duplicates.add(inner.value);
          registered.add(inner.value);
        }
      });
    }
  });
  const onDisk = new Set((testFiles || []).filter((f) => f.endsWith(".test.mjs")));
  for (const f of [...onDisk].sort()) {
    if (!registered.has(f)) {
      errors.push(`Unregistered test file: test/${f} is missing from scripts/run-tests.mjs`);
    }
  }
  for (const f of [...registered].sort()) {
    if (!onDisk.has(f)) {
      errors.push(`Missing test file: scripts/run-tests.mjs references test/${f} which does not exist`);
    }
  }
  for (const f of [...duplicates].sort()) {
    errors.push(`Duplicate test registration: scripts/run-tests.mjs lists test/${f} multiple times`);
  }
  return errors;
}

const TEST_PATH_NORMALIZERS = new Set([
  "normalizeProjectFolder",
  "normalizeProjectRoot",
  "sidebarProjectKey",
  "canonicalSidebarProjectKey",
  "rememberProjectFolder",
  "sameFolder",
  "pathKey",
  "isPathInsideDir",
  "isTempPath",
]);

const isPosixAbsLit = (val) => typeof val === "string" && /^\/(?!\/)/.test(val);

export function checkTestHygiene(testFilesByRel) {
  const errors = [];
  const isVmMod = (v) => v === "vm" || v === "node:vm";
  for (const [rel, code] of Object.entries(testFilesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    const maybeVm = /\b(?:node:)?vm\b/.test(code);
    const maybePathJoin = /\bpath(?:\.join|\[\s*["']join["']\s*\])\s*\(/.test(code);
    const maybePosixPlatform = /\bplatform\s*:\s*["'](?:darwin|linux)["']/.test(code);
    const maybeSqlite = /\b(?:openLocalStateDb|initLocalStateDb|DatabaseSync)\b/.test(code);
    const maybeFcAssert = /\bfc\.assert\s*\(/.test(code);
    if (!maybeVm && !maybePathJoin && !maybePosixPlatform && !maybeSqlite && !maybeFcAssert) continue;
    const ast = parseModuleAst(code);
    if (maybeFcAssert) {
      const walkFc = (node, parent = null) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkFc(item, parent);
          return;
        }
        if (typeof node.type !== "string") return;
        if (
          node.type === "CallExpression"
          && node.callee?.type === "MemberExpression"
          && node.callee.object?.type === "Identifier"
          && node.callee.object.name === "fc"
          && propertyName(node.callee.property, node.callee.computed) === "assert"
          && parent?.type === "ExpressionStatement"
        ) {
          errors.push(`Test hygiene violation: test/${norm}:L${node.loc?.start?.line || 0} calls fc.assert(...) without await/return/assignment (fast-check v5 async failures may settle after test exits)`);
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkFc(v, node);
        }
      };
      walkFc(ast, null);
    }
    if (maybeVm) {
      let hit = false;
      walkAst(ast, (node) => {
        if (hit) return;
        if (
          (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration"
            || node.type === "ExportAllDeclaration" || node.type === "ImportExpression")
          && node.source?.type === "Literal"
          && isVmMod(node.source.value)
        ) {
          hit = true;
        } else if (
          node.type === "CallExpression"
          && node.callee?.type === "Identifier"
          && node.callee.name === "require"
          && node.arguments?.[0]?.type === "Literal"
          && isVmMod(node.arguments[0].value)
        ) {
          hit = true;
        }
      });
      if (hit) {
        errors.push(`Test hygiene violation: test/${norm} cannot import vm/node:vm; use test/helpers/load-plugin.mjs or direct imports`);
      }
    }
    if (maybePathJoin || maybePosixPlatform) {
      const scopes = [new Map()];
      const seenLines = new Set();
      const lookup = (name) => {
        for (let i = scopes.length - 1; i >= 0; i -= 1) {
          if (scopes[i].has(name)) return scopes[i].get(name);
        }
        return null;
      };
      const bind = (name, entry) => {
        if (name) scopes[scopes.length - 1].set(name, entry);
      };
      const bindPattern = (pat, entry = { kind: "other" }) => {
        if (!pat || typeof pat !== "object") return;
        if (pat.type === "Identifier") bind(pat.name, entry);
        else if (pat.type === "AssignmentPattern") bindPattern(pat.left, entry);
        else if (pat.type === "RestElement") bindPattern(pat.argument, entry);
        else if (pat.type === "ArrayPattern") {
          for (const el of pat.elements || []) bindPattern(el, entry);
        } else if (pat.type === "ObjectPattern") {
          for (const prop of pat.properties || []) {
            if (prop.type === "Property") bindPattern(prop.value, entry);
            else if (prop.type === "RestElement") bindPattern(prop.argument, entry);
          }
        }
      };
      const memberPropName = (member) => (!member.computed
        ? member.property?.name
        : (member.property?.type === "Literal" && typeof member.property.value === "string"
          ? member.property.value
          : ""));
      const objPropName = (prop) => (prop?.type !== "Property"
        ? ""
        : (!prop.computed
          ? (prop.key?.name || (prop.key?.type === "Literal" ? String(prop.key.value) : ""))
          : (prop.key?.type === "Literal" ? String(prop.key.value) : "")));
      const isBadHostJoin = (expr) => {
        if (
          expr?.type !== "CallExpression"
          || expr.callee?.type !== "MemberExpression"
          || expr.callee.object?.type !== "Identifier"
          || expr.callee.object.name !== "path"
        ) {
          return false;
        }
        if (memberPropName(expr.callee) !== "join") return false;
        const first = expr.arguments?.[0];
        if (first?.type === "Literal" && isPosixAbsLit(first.value)) return true;
        return first?.type === "Identifier" && lookup(first.name)?.kind === "posix";
      };
      const exprUsesHostTmp = (expr) => {
        if (!expr || typeof expr !== "object") return false;
        if (expr.type === "Identifier") return lookup(expr.name)?.kind === "hostTmp";
        if (expr.type === "TemplateLiteral") return (expr.expressions || []).some(exprUsesHostTmp);
        if (expr.type === "BinaryExpression" && expr.operator === "+") {
          return exprUsesHostTmp(expr.left) || exprUsesHostTmp(expr.right);
        }
        if (expr.type === "CallExpression") {
          const { callee, arguments: args } = expr;
          if (callee?.type === "Identifier" && (callee.name === "mkdtempSync" || callee.name === "tmpdir")) {
            return true;
          }
          if (callee?.type === "MemberExpression" && callee.object?.type === "Identifier") {
            const prop = memberPropName(callee);
            if (callee.object.name === "os" && prop === "tmpdir") return true;
            if (callee.object.name === "fs" && prop === "mkdtempSync") return true;
            if (callee.object.name === "path" && (prop === "join" || prop === "resolve")) {
              return (args || []).some(exprUsesHostTmp);
            }
          }
        }
        return false;
      };
      const objectHasHostTmpEnvPath = (objExpr) => {
        if (objExpr?.type !== "ObjectExpression") return false;
        for (const prop of objExpr.properties || []) {
          const name = objPropName(prop);
          if ((name === "PATH" || name === "Path") && exprUsesHostTmp(prop.value)) {
            return true;
          }
        }
        return false;
      };
      const emit = (line) => {
        if (!seenLines.has(line)) {
          seenLines.add(line);
          errors.push(`Test hygiene violation: test/${norm}:L${line} passes POSIX absolute literal into host path.join() inside a path normalizer; use path.posix.join(), os.tmpdir(), or a win32/posix branch`);
        }
      };
      const emitPosixPathTrap = (line, plat) => {
        const key = `posix-path-trap:${line}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          errors.push(`Test hygiene violation: test/${norm}:L${line} passes host temp path into env.PATH with hardcoded POSIX platform "${plat}"; on Windows C:\\... splits on ':'. Use process.platform === "win32" ? "win32" : "${plat}", pass pathEntries, or use a virtual POSIX path`);
        }
      };
      const classifyBinding = (init) => {
        if (init?.type === "Literal" && isPosixAbsLit(init.value)) return { kind: "posix" };
        if (isBadHostJoin(init)) return { kind: "badJoin" };
        if (exprUsesHostTmp(init)) return { kind: "hostTmp" };
        if (objectHasHostTmpEnvPath(init)) return { kind: "hostTmpEnv" };
        return { kind: "other" };
      };
      const checkArgExpr = (expr) => {
        if (!expr || typeof expr !== "object") return;
        if (isBadHostJoin(expr)) {
          emit(expr.loc?.start?.line || 0);
        } else if (expr.type === "Identifier" && lookup(expr.name)?.kind === "badJoin") {
          emit(expr.loc?.start?.line || 0);
        }
        for (const [k, v] of Object.entries(expr)) {
          if (k === "loc" || k === "range" || k === "start" || k === "end") continue;
          if (k === "callee" && expr.type === "CallExpression") continue;
          if (k === "key" && expr.type === "Property" && !expr.computed) continue;
          if (k === "property" && expr.type === "MemberExpression" && !expr.computed) continue;
          if (Array.isArray(v)) {
            for (const item of v) checkArgExpr(item);
          } else if (v && typeof v === "object" && typeof v.type === "string") {
            checkArgExpr(v);
          }
        }
      };
      const walkScoped = (node, hostTmpFirstParam = false) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkScoped(item);
          return;
        }
        if (typeof node.type !== "string") return;

        if (node.type === "FunctionDeclaration") {
          if (node.id?.type === "Identifier") bind(node.id.name, { kind: "other" });
          scopes.push(new Map());
          for (const p of node.params || []) bindPattern(p);
          walkScoped(node.body);
          scopes.pop();
          return;
        }
        if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
          scopes.push(new Map());
          if (node.id?.type === "Identifier") bind(node.id.name, { kind: "other" });
          for (let i = 0; i < (node.params || []).length; i += 1) {
            bindPattern(node.params[i], i === 0 && hostTmpFirstParam ? { kind: "hostTmp" } : { kind: "other" });
          }
          walkScoped(node.body);
          scopes.pop();
          return;
        }
        if (node.type === "BlockStatement" || node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement" || node.type === "CatchClause") {
          scopes.push(new Map());
          if (node.type === "CatchClause") bindPattern(node.param);
          for (const [k, v] of Object.entries(node)) {
            if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range" || k === "param") continue;
            if (v && typeof v === "object") walkScoped(v);
          }
          scopes.pop();
          return;
        }
        if (node.type === "VariableDeclarator") {
          if (node.init) walkScoped(node.init);
          if (node.id?.type === "Identifier") {
            bind(node.id.name, classifyBinding(node.init));
          } else {
            bindPattern(node.id);
          }
          return;
        }
        if (node.type === "AssignmentExpression" && node.operator === "=" && node.left?.type === "Identifier") {
          if (node.right) walkScoped(node.right);
          const next = classifyBinding(node.right);
          let targetScope = scopes[scopes.length - 1];
          for (let i = scopes.length - 1; i >= 0; i -= 1) {
            if (scopes[i].has(node.left.name)) {
              targetScope = scopes[i];
              break;
            }
          }
          targetScope.set(node.left.name, next);
          return;
        }
        if (maybePosixPlatform && node.type === "ObjectExpression") {
          let posixPlat = "";
          let hasPathEntries = false;
          let envNode = null;
          for (const prop of node.properties || []) {
            const name = objPropName(prop);
            if (name === "pathEntries") {
              hasPathEntries = true;
            } else if (name === "platform" && prop.value?.type === "Literal" && (prop.value.value === "darwin" || prop.value.value === "linux")) {
              posixPlat = prop.value.value;
            } else if (name === "env") {
              envNode = prop.value;
            }
          }
          if (posixPlat && !hasPathEntries && envNode) {
            const badEnv = objectHasHostTmpEnvPath(envNode)
              || (envNode.type === "Identifier" && lookup(envNode.name)?.kind === "hostTmpEnv");
            if (badEnv) emitPosixPathTrap(node.loc?.start?.line || 0, posixPlat);
          }
        }
        if (node.type === "CallExpression") {
          const calleeName = node.callee?.type === "Identifier"
            ? node.callee.name
            : (node.callee?.type === "MemberExpression" && !node.callee.computed ? node.callee.property?.name : "");
          if (maybePathJoin && TEST_PATH_NORMALIZERS.has(calleeName)) {
            for (const arg of node.arguments || []) checkArgExpr(arg);
          }
          if (calleeName === "withTempDir") {
            walkScoped(node.callee);
            for (let i = 0; i < (node.arguments || []).length; i += 1) {
              const arg = node.arguments[i];
              const isCb = i === 0 && (arg?.type === "ArrowFunctionExpression" || arg?.type === "FunctionExpression");
              walkScoped(arg, isCb);
            }
            return;
          }
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkScoped(v);
        }
      };
      walkScoped(ast);
    }
    if (maybeSqlite) {
      const isSqliteOpenExpr = (expr) => {
        if (!expr || typeof expr !== "object") return false;
        if (expr.type === "ConditionalExpression") return isSqliteOpenExpr(expr.consequent) || isSqliteOpenExpr(expr.alternate);
        if (expr.type === "LogicalExpression") return isSqliteOpenExpr(expr.left) || isSqliteOpenExpr(expr.right);
        if (expr.type === "CallExpression" && expr.callee?.type === "Identifier") {
          return expr.callee.name === "openLocalStateDb" || expr.callee.name === "initLocalStateDb";
        }
        if (expr.type === "NewExpression" && expr.callee?.type === "Identifier") {
          return expr.callee.name === "DatabaseSync";
        }
        return false;
      };
      const sqlScopes = [];
      const markUsed = (name) => {
        for (let i = sqlScopes.length - 1; i >= 0; i -= 1) {
          if (sqlScopes[i].opened.has(name)) {
            sqlScopes[i].closedOrEscaped.add(name);
            return;
          }
        }
      };
      const enterSqlScope = () => sqlScopes.push({ opened: new Map(), closedOrEscaped: new Set() });
      const exitSqlScope = () => {
        const sc = sqlScopes.pop();
        if (!sc) return;
        for (const [name, line] of sc.opened) {
          if (!sc.closedOrEscaped.has(name)) {
            errors.push(`Test hygiene violation: test/${norm}:L${line} opens SQLite handle "${name}" without closing it (causes EBUSY on Windows temp cleanup); call ${name}?.close?.() in finally`);
          }
        }
      };
      const walkSql = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkSql(item);
          return;
        }
        if (typeof node.type !== "string") return;
        const isScope = node.type === "Program" || node.type === "FunctionDeclaration"
          || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression"
          || node.type === "BlockStatement";
        if (isScope) enterSqlScope();
        if (node.type === "ExpressionStatement" && isSqliteOpenExpr(node.expression)) {
          errors.push(`Test hygiene violation: test/${norm}:L${node.loc?.start?.line || 0} discards SQLite handle without closing it (causes EBUSY on Windows temp cleanup)`);
        }
        if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && isSqliteOpenExpr(node.init)) {
          sqlScopes[sqlScopes.length - 1]?.opened.set(node.id.name, node.loc?.start?.line || 0);
        }
        if (node.type === "CallExpression") {
          const callee = node.callee?.type === "ChainExpression" ? node.callee.expression : node.callee;
          if (
            callee?.type === "MemberExpression"
            && callee.object?.type === "Identifier"
            && !callee.computed
            && callee.property?.name === "close"
          ) {
            markUsed(callee.object.name);
          }
          const isNonEscapingCall = (callee?.type === "MemberExpression" && callee.object?.type === "Identifier" && (callee.object.name === "assert" || callee.object.name === "console"))
            || (callee?.type === "Identifier" && callee.name === "expect");
          if (!isNonEscapingCall) {
            for (const arg of node.arguments || []) {
              if (arg?.type === "Identifier") markUsed(arg.name);
            }
          }
        }
        if (node.type === "ReturnStatement" && node.argument?.type === "Identifier") {
          markUsed(node.argument.name);
        }
        if (node.type === "AssignmentExpression" && node.left?.type === "MemberExpression" && node.right?.type === "Identifier") {
          markUsed(node.right.name);
        }
        if (node.type === "Property" && node.value?.type === "Identifier") {
          markUsed(node.value.name);
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkSql(v);
        }
        if (isScope) exitSqlScope();
      };
      walkSql(ast);
    }
  }
  return errors;
}
