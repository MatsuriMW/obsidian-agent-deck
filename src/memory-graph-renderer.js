// Canvas 2D rendering & theme palettes for the Memory Knowledge Graph view.

import { MEMORY_KINDS } from "./memory-store.js";
import { neighborhoodOf } from "./memory-graph-data.js";
import { t } from "./i18n.js";

export function isDarkTheme() {
  return typeof document !== "undefined" && Boolean(document.body?.classList?.contains?.("theme-dark"));
}

export function reducedMotionPreferred() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export function themePalette(style, dark) {
  if (style === "observatory") {
    return {
      bg: "#090e1c",
      bgEdge: "#060913",
      vignette: "rgba(38, 72, 138, 0.28)",
      ringStroke: "rgba(145, 174, 228, 0.08)",
      tickStroke: "rgba(145, 174, 228, 0.16)",
      starDot: "rgba(210, 226, 255, 0.26)",
      clusterFill: "rgba(94, 184, 255, 0.045)",
      clusterStroke: "rgba(145, 185, 245, 0.18)",
      clusterText: "rgba(196, 218, 252, 0.86)",
      nodeStroke: "#0b1120",
      label: "#ecf2fc",
      muted: "#9eb2d4",
      pillBg: "rgba(11, 17, 32, 0.86)",
      pillBorder: "rgba(145, 174, 228, 0.22)",
      edge: "rgba(130, 165, 225, 0.18)",
      edgeHot: "rgba(165, 216, 255, 0.90)",
      sourceEdge: "rgba(110, 136, 182, 0.12)",
      conflict: "#ff6b78",
      supersedes: "#7f91b5",
      project: "#f1f5ff",
      concept: "#8fa8d4",
      conceptFill: "rgba(143, 168, 212, 0.16)",
      ghostConcept: "#9cc0f8",
      source: "#6e82a6",
      kinds: { fact: "#5eb8ff", preference: "#e879b9", lesson: "#f5b84c", pattern: "#3dd6a3" },
      trust: { high: "#3dd6a3", medium: "#f5b84c", low: "#6e82a6", disputed: "#ff6b78" },
      heatStops: ["#4b5b7a", "#6e8de0", "#e39e48", "#ff6b78"],
      glow: true,
      rings: true,
      starfield: true,
    };
  }
  return dark
    ? {
        bg: "#181715",
        gridDot: "rgba(235, 228, 216, 0.075)",
        clusterFill: "rgba(215, 202, 184, 0.045)",
        clusterStroke: "rgba(215, 202, 184, 0.15)",
        clusterText: "rgba(225, 214, 198, 0.78)",
        nodeStroke: "#181715",
        label: "#ece6dc",
        muted: "#aba091",
        pillBg: "rgba(24, 23, 21, 0.88)",
        pillBorder: "rgba(235, 228, 216, 0.14)",
        edge: "rgba(215, 202, 184, 0.16)",
        edgeHot: "rgba(236, 230, 220, 0.82)",
        sourceEdge: "rgba(190, 180, 165, 0.11)",
        conflict: "#e0766e",
        supersedes: "#a69c8e",
        project: "#ece5d8",
        concept: "#a89d8f",
        conceptFill: "rgba(168, 157, 143, 0.16)",
        ghostConcept: "#b9ad9e",
        source: "#999186",
        kinds: { fact: "#78a9d6", preference: "#cf86a8", lesson: "#dfb06a", pattern: "#6ec4a4" },
        trust: { high: "#6ec4a4", medium: "#dfb06a", low: "#999186", disputed: "#e0766e" },
        heatStops: ["#6e675e", "#8f85ad", "#cf8863", "#e06e67"],
        glow: false,
        rings: false,
        starfield: false,
      }
    : {
        bg: "#f8f6f1",
        gridDot: "rgba(60, 52, 44, 0.075)",
        clusterFill: "rgba(156, 144, 128, 0.055)",
        clusterStroke: "rgba(120, 108, 92, 0.16)",
        clusterText: "rgba(74, 65, 55, 0.78)",
        nodeStroke: "#f8f6f1",
        label: "#26221e",
        muted: "#6d645b",
        pillBg: "rgba(248, 246, 241, 0.90)",
        pillBorder: "rgba(60, 52, 44, 0.12)",
        edge: "rgba(102, 92, 80, 0.16)",
        edgeHot: "rgba(44, 39, 35, 0.78)",
        sourceEdge: "rgba(130, 120, 108, 0.12)",
        conflict: "#c9524c",
        supersedes: "#8a8177",
        project: "#262320",
        concept: "#7c7267",
        conceptFill: "rgba(124, 114, 103, 0.14)",
        ghostConcept: "#7c7267",
        source: "#9a9186",
        kinds: { fact: "#3d6e9e", preference: "#a45c7d", lesson: "#c28435", pattern: "#3e8b70" },
        trust: { high: "#3e8b70", medium: "#c28435", low: "#9a9186", disputed: "#c9524c" },
        heatStops: ["#b7b0a6", "#7a86a8", "#cc7d56", "#c9524c"],
        glow: false,
        rings: false,
        starfield: false,
      };
}

export function drawPolygon(ctx, cx, cy, sides, radius, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function nodeFillColor(node, pal, colorBy, maxHits = 1) {
  if (node.nodeType === "project") return pal.project;
  if (node.nodeType === "concept") return node.promotionReady ? pal.ghostConcept : pal.concept;
  if (node.nodeType === "source") return pal.source;

  if (colorBy === "trust") {
    if (node.hasConflict) return pal.trust.disputed;
    return pal.trust[node.trust] || pal.trust.medium;
  }
  if (colorBy === "heat") {
    const maxH = Math.max(1, maxHits || 1);
    const ratio = Math.min(1, Math.log2(1 + (node.hits || 0)) / Math.log2(1 + maxH));
    const idx = ratio >= 0.72 ? 3 : ratio >= 0.4 ? 2 : ratio > 0.05 ? 1 : 0;
    return pal.heatStops[idx];
  }
  return pal.kinds[node.kind] || pal.kinds.fact;
}

function drawBackdrop(ctx, w, h, style, pal) {
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  if (style === "observatory") {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.hypot(w, h) * 0.58;
    const grad = ctx.createRadialGradient(cx, cy, 24, cx, cy, maxR);
    grad.addColorStop(0, pal.vignette);
    grad.addColorStop(1, pal.bgEdge || "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (pal.starfield) {
      ctx.fillStyle = pal.starDot;
      for (let i = 0; i < 64; i++) {
        const sx = ((i * 2654435761) % 997) / 997 * w;
        const sy = (((i + 17) * 1597334677) % 991) / 991 * h;
        const sr = i % 5 === 0 ? 1.3 : 0.8;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.strokeStyle = pal.ringStroke;
    ctx.lineWidth = 1;
    for (const r of [110, 210, 320, 440]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = pal.tickStroke;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 314, cy + Math.sin(a) * 314);
      ctx.lineTo(cx + Math.cos(a) * 326, cy + Math.sin(a) * 326);
      ctx.stroke();
    }
    return;
  }

  const step = 28;
  ctx.fillStyle = pal.gridDot;
  for (let gx = (w % step) * 0.5; gx < w; gx += step) {
    for (let gy = (h % step) * 0.5; gy < h; gy += step) {
      ctx.fillRect(gx, gy, 1.2, 1.2);
    }
  }
}

export function drawMemoryGraph(canvas, view) {
  const ctx = canvas?.getContext?.("2d");
  if (!ctx) return;

  const w = Math.max(240, view.canvasSize.width || 960);
  const h = Math.max(200, view.canvasSize.height || 640);
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) ? Math.min(2.5, window.devicePixelRatio) : 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const pal = themePalette(view.visualStyle, isDarkTheme());
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBackdrop(ctx, w, h, view.visualStyle, pal);

  const scale = view.camera.scale || 1;
  ctx.translate(w * 0.5, h * 0.5);
  ctx.scale(scale, scale);
  ctx.translate(-view.camera.x, -view.camera.y);

  if (view.layoutMode === "cluster" && view.layoutState.clusterCenters?.size) {
    for (const cc of view.layoutState.clusterCenters.values()) {
      if (!cc.label && !cc.isKindCluster && cc.count === 0) continue;
      const clTitle = cc.label
        ? `${cc.label} · ${cc.count}`
        : cc.isKindCluster
          ? `${t(MEMORY_KINDS[cc.kind] || cc.kind)} · ${cc.count}`
          : "";
      ctx.save();
      ctx.fillStyle = pal.clusterFill;
      ctx.strokeStyle = pal.clusterStroke;
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([4 / scale, 4 / scale]);
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, cc.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (clTitle) {
        ctx.setLineDash([]);
        ctx.fillStyle = pal.clusterText;
        ctx.font = `600 ${Math.max(10.5, 12 / Math.sqrt(scale))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(clTitle, cc.x, cc.y - cc.radius - 8);
      }
      ctx.restore();
    }
  }

  const activeId = view.focusRootId || view.hoveredId || view.selectedId;
  const spot = activeId ? neighborhoodOf(view.model, activeId, 1) : null;

  for (const edge of view.model.edges) {
    const ps = view.layoutState.positions.get(edge.source);
    const pt = view.layoutState.positions.get(edge.target);
    if (!ps || !pt) continue;

    const inSpot = !spot || spot.edgeSet.has(edge);
    const isDirect = spot && (edge.source === activeId || edge.target === activeId);
    const alpha = !spot ? 1 : isDirect ? 1 : inSpot ? 0.45 : 0.045;

    ctx.save();
    ctx.globalAlpha = alpha;
    const mx = (ps.x + pt.x) * 0.5;
    const my = (ps.y + pt.y) * 0.5;
    const dx = pt.x - ps.x;
    const dy = pt.y - ps.y;
    const bend = edge.edgeType === "conflict" ? 0.16 : 0.09;
    const cpx = mx - dy * bend;
    const cpy = my + dx * bend;

    if (edge.edgeType === "conflict") {
      ctx.strokeStyle = pal.conflict;
      ctx.lineWidth = (isDirect ? 2.1 : 1.35) / scale;
      ctx.setLineDash([5 / scale, 3 / scale]);
    } else if (edge.edgeType === "supersedes") {
      ctx.strokeStyle = pal.supersedes;
      ctx.lineWidth = 1.2 / scale;
      ctx.setLineDash([3 / scale, 3 / scale]);
    } else if (edge.edgeType === "extends") {
      ctx.strokeStyle = pal.concept;
      ctx.lineWidth = 1.35 / scale;
    } else if (edge.edgeType === "source") {
      ctx.strokeStyle = isDirect ? pal.edgeHot : pal.sourceEdge;
      ctx.lineWidth = 0.9 / scale;
      ctx.setLineDash([2 / scale, 3 / scale]);
    } else {
      ctx.strokeStyle = isDirect ? pal.edgeHot : pal.edge;
      ctx.lineWidth = (isDirect ? 1.6 : 0.95) / scale;
    }

    ctx.beginPath();
    ctx.moveTo(ps.x, ps.y);
    ctx.quadraticCurveTo(cpx, cpy, pt.x, pt.y);
    ctx.stroke();

    if ((edge.edgeType === "extends" || edge.edgeType === "supersedes") && inSpot) {
      const ax = 0.0625 * ps.x + 0.375 * cpx + 0.5625 * pt.x;
      const ay = 0.0625 * ps.y + 0.375 * cpy + 0.5625 * pt.y;
      const angle = Math.atan2(pt.y - ay, pt.x - ax);
      const r = 6 / scale;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(ax - r * Math.cos(angle - 0.5), ay - r * Math.sin(angle - 0.5));
      ctx.lineTo(ax, ay);
      ctx.lineTo(ax - r * Math.cos(angle + 0.5), ay - r * Math.sin(angle + 0.5));
      ctx.stroke();
    }
    if (edge.edgeType === "conflict" && inSpot) {
      ctx.setLineDash([]);
      ctx.fillStyle = pal.conflict;
      drawPolygon(ctx, (mx + cpx) * 0.5, (my + cpy) * 0.5, 4, 3 / Math.sqrt(scale));
      ctx.fill();
    }
    ctx.restore();
  }

  const labelCandidates = [];
  for (const node of view.model.nodes) {
    const p = view.layoutState.positions.get(node.id);
    if (!p) continue;

    const isSelf = node.id === activeId;
    const isHop1 = spot?.hop1?.has(node.id);
    const alpha = !spot || isSelf || isHop1 ? 1 : 0.12;
    const fill = nodeFillColor(node, pal, view.colorBy, view.model.maxHits);
    const r = node.radius || 7;

    ctx.save();
    ctx.globalAlpha = alpha;

    if (pal.glow && (isSelf || isHop1 || node.nodeType === "project" || (node.nodeType === "memory" && node.verified))) {
      ctx.shadowColor = fill;
      ctx.shadowBlur = isSelf ? 18 : node.nodeType === "project" ? 14 : 7;
    }

    if (node.nodeType === "project") {
      drawPolygon(ctx, p.x, p.y, 6, r, Math.PI / 6);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.6 / scale;
      ctx.strokeStyle = pal.nodeStroke;
      ctx.stroke();
      ctx.strokeStyle = fill;
      ctx.globalAlpha = alpha * 0.42;
      ctx.lineWidth = 1.1 / scale;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();
    } else if (node.nodeType === "concept") {
      const isHub = (node.memoryCount || 0) >= 3;
      drawPolygon(ctx, p.x, p.y, 4, r);
      ctx.fillStyle = isHub ? fill : (pal.conceptFill || pal.bg);
      ctx.fill();
      ctx.shadowBlur = 0;
      if (node.promotionReady) {
        ctx.setLineDash([2.5 / scale, 2.2 / scale]);
        ctx.strokeStyle = fill;
        ctx.lineWidth = 1.35 / scale;
        ctx.stroke();
      } else {
        ctx.strokeStyle = isHub ? pal.nodeStroke : fill;
        ctx.lineWidth = 1.15 / scale;
        ctx.stroke();
      }
    } else if (node.nodeType === "source") {
      const side = r * 1.5;
      ctx.fillStyle = fill;
      ctx.fillRect(p.x - side * 0.5, p.y - side * 0.5, side, side);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = pal.nodeStroke;
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(p.x - side * 0.5, p.y - side * 0.5, side, side);
    } else {
      if (node.verified) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = pal.nodeStroke;
        ctx.lineWidth = 1.25 / scale;
        ctx.stroke();
        ctx.fillStyle = fill;
        ctx.globalAlpha = alpha * 0.16;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 3.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.globalAlpha = alpha * 0.68;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = fill;
        ctx.lineWidth = 1.2 / scale;
        ctx.stroke();
      }

      if (node.hasConflict) {
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = pal.conflict;
        ctx.lineWidth = 1.6 / scale;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 3.4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    if (isSelf) {
      ctx.shadowBlur = 0;
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.label;
      ctx.lineWidth = 1.8 / scale;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();

    const eligible =
      isSelf ||
      isHop1 ||
      node.nodeType === "project" ||
      (node.nodeType === "concept" && ((node.memoryCount || 0) >= 3 || ((node.memoryCount || 0) >= 2 && scale >= 0.78) || scale >= 1.25)) ||
      view.model.nodes.length <= 24 ||
      scale >= 1.35;
    if (eligible && node.shortLabel) {
      const prio = isSelf
        ? 1000
        : isHop1
          ? 820
          : node.nodeType === "project"
            ? 680
            : node.nodeType === "concept"
              ? 360 + (node.memoryCount || 1) * 28
              : 160 + (node.hits || 0) * 12 + (node.degree || 0) * 6 + (node.verified ? 15 : 0);
      labelCandidates.push({ node, p, r, isSelf, isHop1, alpha, prio });
    }
  }

  ctx.restore();

  if (labelCandidates.length) {
    labelCandidates.sort((a, b) => b.prio - a.prio);
    const placed = [];
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const item of labelCandidates) {
      const { node, p, r, isSelf, isHop1, alpha } = item;
      const sx = (p.x - view.camera.x) * scale + w * 0.5;
      const sy = (p.y - view.camera.y) * scale + h * 0.5 + r * scale + 11;
      if (sx < -80 || sx > w + 80 || sy < -30 || sy > h + 30) continue;

      const isHub = node.nodeType === "project" || (node.nodeType === "concept" && (node.memoryCount || 0) >= 3);
      const fontSize = node.nodeType === "project" ? 11.5 : 10.5;
      ctx.font = `${isSelf || isHub ? "600" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
      const measured = ctx.measureText?.(node.shortLabel)?.width;
      const tw = typeof measured === "number" && measured > 0 ? measured : node.shortLabel.length * fontSize * 0.72;
      const pillW = tw + 12;
      const pillH = fontSize + 7;
      const bx = sx - pillW * 0.5;
      const by = sy - pillH * 0.5;

      const hits = !isSelf && placed.some((q) => (
        bx < q.x + q.w + 5 && bx + pillW + 5 > q.x && by < q.y + q.h + 3 && by + pillH + 3 > q.y
      ));
      if (hits) continue;
      placed.push({ x: bx, y: by, w: pillW, h: pillH });

      ctx.save();
      ctx.globalAlpha = isSelf || isHop1 ? 1 : Math.min(0.95, alpha + 0.1);
      drawRoundedRect(ctx, bx, by, pillW, pillH, 5);
      ctx.fillStyle = pal.pillBg;
      ctx.fill();
      if (isSelf || isHop1 || node.nodeType === "project") {
        ctx.strokeStyle = isSelf ? pal.label : pal.pillBorder;
        ctx.lineWidth = isSelf ? 1.2 : 0.8;
        ctx.stroke();
      }
      ctx.fillStyle = isSelf || isHop1 || node.nodeType === "project" ? pal.label : pal.muted;
      ctx.fillText(node.shortLabel, sx, sy + 0.5);
      ctx.restore();
    }
    ctx.restore();
  }
}
