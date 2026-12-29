import * as espree from "espree";

import { AGENT_DECK_DESIGN_CONFIG } from "./config.mjs";
import { checkCssDesignRules } from "./css-rules.mjs";

function walkAst(node, visit) {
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

function getStaticStringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    let out = "";
    for (let i = 0; i < node.quasis.length; i++) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
      if (i < node.expressions.length) {
        const exprVal = getStaticStringValue(node.expressions[i]);
        if (exprVal == null) return null;
        out += exprVal;
      }
    }
    return out;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = getStaticStringValue(node.left);
    if (left == null) return null;
    const right = getStaticStringValue(node.right);
    if (right == null) return null;
    return left + right;
  }
  return null;
}

function getPropertyKey(propNode, computed) {
  if (!propNode) return null;
  if (!computed && propNode.type === "Identifier") return propNode.name;
  return getStaticStringValue(propNode);
}

const JS_STYLE_PROP_TO_CSS = {
  fontFamily: "font-family",
  font: "font",
  textTransform: "text-transform",
  letterSpacing: "letter-spacing",
  backdropFilter: "backdrop-filter",
  webkitBackdropFilter: "-webkit-backdrop-filter",
  backgroundClip: "background-clip",
  webkitBackgroundClip: "-webkit-background-clip",
  background: "background",
  backgroundColor: "background-color",
  backgroundImage: "background-image",
  boxShadow: "box-shadow",
  textShadow: "text-shadow",
  filter: "filter",
  webkitFilter: "-webkit-filter",
  color: "color",
  outline: "outline",
  outlineColor: "outline-color",
  border: "border",
  borderTop: "border-top",
  borderRight: "border-right",
  borderBottom: "border-bottom",
  borderLeft: "border-left",
  borderBlock: "border-block",
  borderBlockStart: "border-block-start",
  borderBlockEnd: "border-block-end",
  borderInline: "border-inline",
  borderInlineStart: "border-inline-start",
  borderInlineEnd: "border-inline-end",
  borderColor: "border-color",
};

function unwrapChain(node) {
  return node?.type === "ChainExpression" ? node.expression : node;
}

function isStyleMember(node) {
  const inner = unwrapChain(node);
  return inner?.type === "MemberExpression" && getPropertyKey(inner.property, inner.computed) === "style";
}

function makeInlineLintConfig(config) {
  return {
    ...config,
    ignoreFiles: new Set(),
    fontFamilyAllowFiles: new Set(),
    backdropAllowFiles: new Set(),
    gradientTextAllowFiles: new Set(),
    scopedRootRules: {},
    importantAllowFiles: new Set(),
    importantCaps: {},
    edgeHighlightCaps: {},
    uppercaseCaps: {},
    gradientCaps: {},
    chromaticColorCaps: {},
    tokenFiles: new Set(),
  };
}

function runInlineCssLint(rel, line, syntheticCss, config) {
  const key = `js-inline/${rel}`;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return checkCssDesignRules(
    { [key]: syntheticCss },
    makeInlineLintConfig(config),
    { filePrefix: "src/" },
  ).map((msg) => msg.replace(new RegExp(`src/${escaped}:\\d+`), `src/${rel}:${line}`));
}

/**
 * Catch inline style bypasses in JS (`el.style.*`, `setProperty`, `cssText`, `setAttribute("style", ...)`,
 * `Object.assign(el.style, { ... })`, `el.setCssStyles({ ... })`, `el.setCssProps({ ... })`).
 */
export function checkJsInlineDesignSlop(jsFilesByRel, config = AGENT_DECK_DESIGN_CONFIG) {
  const errors = [];
  for (const rel of Object.keys(jsFilesByRel).sort()) {
    const code = jsFilesByRel[rel];
    if (!code || (!code.includes("style") && !code.includes("setAttribute") && !code.includes("setCssStyles") && !code.includes("setCssProps"))) {
      continue;
    }
    const ast = espree.parse(code, { ecmaVersion: "latest", sourceType: "module", loc: true });
    walkAst(ast, (node) => {
      if (node.type === "AssignmentExpression" && node.left?.type === "MemberExpression" && isStyleMember(node.left.object)) {
        const jsProp = getPropertyKey(node.left.property, node.left.computed);
        const val = getStaticStringValue(node.right);
        if (val == null) return;
        const line = node.loc?.start?.line || 1;
        if (jsProp === "cssText") {
          errors.push(...runInlineCssLint(rel, line, `:scope { ${val} }`, config));
        } else if (jsProp && JS_STYLE_PROP_TO_CSS[jsProp]) {
          errors.push(...runInlineCssLint(rel, line, `:scope {\n${JS_STYLE_PROP_TO_CSS[jsProp]}: ${val};\n}`, config));
        }
      } else if (node.type === "CallExpression" && node.callee?.type === "MemberExpression") {
        const method = getPropertyKey(node.callee.property, node.callee.computed);
        const line = node.loc?.start?.line || 1;
        if (method === "setProperty" && isStyleMember(node.callee.object)) {
          const cssProp = getStaticStringValue(node.arguments?.[0])?.trim().toLowerCase();
          const cssVal = getStaticStringValue(node.arguments?.[1]);
          const priority = getStaticStringValue(node.arguments?.[2])?.trim().toLowerCase();
          if (cssProp && cssVal != null) {
            const fullVal = priority === "important" ? `${cssVal} !important` : cssVal;
            errors.push(...runInlineCssLint(rel, line, `:scope {\n${cssProp}: ${fullVal};\n}`, config));
          }
        } else if (method === "setAttribute") {
          const attr = getStaticStringValue(node.arguments?.[0])?.trim().toLowerCase();
          const cssText = getStaticStringValue(node.arguments?.[1]);
          if (attr === "style" && cssText != null) errors.push(...runInlineCssLint(rel, line, `:scope { ${cssText} }`, config));
        } else {
          const isAssignStyle = method === "assign"
            && node.callee.object?.type === "Identifier"
            && node.callee.object.name === "Object"
            && isStyleMember(node.arguments?.[0]);
          const isCssBag = method === "setCssStyles" || method === "setCssProps";
          const objArg = isAssignStyle ? node.arguments?.[1] : (isCssBag ? node.arguments?.[0] : null);
          if (objArg?.type === "ObjectExpression") {
            for (const propNode of objArg.properties || []) {
              if (propNode.type !== "Property") continue;
              const rawKey = getPropertyKey(propNode.key, propNode.computed);
              const val = getStaticStringValue(propNode.value);
              if (!rawKey || val == null) continue;
              const cssProp = JS_STYLE_PROP_TO_CSS[rawKey] || (rawKey.includes("-") ? rawKey.toLowerCase() : null);
              if (!cssProp) continue;
              const pLine = propNode.loc?.start?.line || line;
              errors.push(...runInlineCssLint(rel, pLine, `:scope {\n${cssProp}: ${val};\n}`, config));
            }
          }
        }
      }
    });
  }
  return errors;
}
