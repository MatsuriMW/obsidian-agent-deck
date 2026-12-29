import path from "node:path";

import { fileURLToPath } from "node:url";

import * as espree from "espree";

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function normalizeArchRel(rel) {
  return path.posix.normalize(String(rel || "").replace(/\\/g, "/")).replace(/^(?:\.\/|\/)+/, "");
}

export function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  if (typeof node.type === "string") visit(node);
  for (const [key, val] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (val && typeof val === "object") walkAst(val, visit);
  }
}

export function parseModuleAst(source) {
  return espree.parse(String(source || ""), {
    ecmaVersion: "latest",
    sourceType: "module",
    loc: true,
  });
}

export function getJsStaticStringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    let out = "";
    for (let i = 0; i < node.quasis.length; i += 1) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
      if (i < node.expressions.length) {
        const exprVal = getJsStaticStringValue(node.expressions[i]);
        if (exprVal == null) return null;
        out += exprVal;
      }
    }
    return out;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = getJsStaticStringValue(node.left);
    if (left == null) return null;
    const right = getJsStaticStringValue(node.right);
    if (right == null) return null;
    return left + right;
  }
  return null;
}

export const propertyName = (node, computed) => computed || node?.type === "Literal" ? node?.value : node?.name;
