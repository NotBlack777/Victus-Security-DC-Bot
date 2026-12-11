'use strict';

/**
 * Canvas information cards — Victus Cloud UI edition.
 *
 * Uses the Victus public palette (white #FFFFFF, pale lavender #F5F1FF,
 * near-black #17131F, brand purple #5B2ACB, warm yellow #F4C84B, border
 * #E8E1F2, muted #68616F) with bundled Bricolage Grotesque and JetBrains Mono
 * fonts in `assets/fonts`.
 *
 * Supports:
 *   - Header band on pale lavender with state tile, eyebrow, title, subtitle,
 *     and an optional semantic status pill.
 *   - Optional `metrics` strip (2–4 key-stat tiles).
 *   - Optional `groups` (1- or 2-column bordered detail panels with hairlines).
 *   - Backwards-compatible `rows` + `pills` for all existing card callers.
 *
 * Cards are cached by their content, and return null if canvas/fonts cannot load.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { drawStateGlyph } = require('./banner');

const VC = {
  white: '#FFFFFF',
  lavender: '#F5F1FF',
  lavenderDeep: '#EDE7FA',
  ink: '#17131F',
  purple: '#5B2ACB',
  yellow: '#F4C84B',
  yellowSoft: '#FFFBEB',
  line: '#E8E1F2',
  muted: '#68616F',
  okBg: '#DCFCE7',
  okBorder: '#BBF7D0',
  okText: '#15803D',
  okDot: '#16A34A',
  warnBg: '#FEF3C7',
  warnBorder: '#F4C84B',
  warnText: '#92400E',
  warnDot: '#D97706',
  dangerBg: '#FEE2E2',
  dangerBorder: '#FECACA',
  dangerText: '#B91C1C',
  dangerDot: '#DC2626',
};

const WIDTH = 1040;
const PAD = 48;
const TILE = 156;
const TILE_RADIUS = 28;
const HEADER_GAP = 38;
const TEXT_X = PAD + TILE + HEADER_GAP;
const MAX_CACHE = 96;

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONT_FILES = [
  ['BricolageGrotesque-Regular.ttf', 'VictusBricolageRegular', 'regular'],
  ['BricolageGrotesque-SemiBold.ttf', 'VictusBricolageSemi', 'semi'],
  ['BricolageGrotesque-Bold.ttf', 'VictusBricolageBold', 'bold'],
  ['JetBrainsMono-Medium.ttf', 'VictusMono', 'mono'],
  ['Inter-Regular.ttf', 'VictusFallbackRegular', 'fallbackRegular'],
  ['Inter-SemiBold.ttf', 'VictusFallbackSemi', 'fallbackSemi'],
];

let lib = null;
let libChecked = false;
let fonts = null;

/** Load @napi-rs/canvas once; null when it is not available. */
function getCanvas() {
  if (libChecked) return lib;
  libChecked = true;
  try {
    lib = require('@napi-rs/canvas');
  } catch (err) {
    lib = null;
    console.warn(`[card] Canvas rendering disabled (${err.message}).`);
  }
  return lib;
}

/** Register bundled Bricolage Grotesque, JetBrains Mono, and Inter fallback. */
function getFonts() {
  if (fonts) return fonts;
  const canvasLib = getCanvas();
  if (!canvasLib) return null;

  const loaded = {};
  for (const [file, alias, key] of FONT_FILES) {
    try {
      canvasLib.GlobalFonts.registerFromPath(path.join(FONT_DIR, file), alias);
      if (canvasLib.GlobalFonts.has(alias)) loaded[key] = alias;
    } catch (err) {
      console.warn(`[card] Could not load ${file} (${err.message}).`);
    }
  }

  const fallback = canvasLib.GlobalFonts.families?.[0]?.family ?? null;
  const regular = loaded.regular ?? loaded.fallbackRegular ?? fallback;
  if (!regular) {
    console.warn('[card] No font available, card rendering disabled.');
    return null;
  }

  const semi = loaded.semi ?? loaded.fallbackSemi ?? regular;
  const bold = loaded.bold ?? semi;
  const mono = loaded.mono ?? regular;

  fonts = {
    regular,
    semi,
    bold,
    mono,
    semiWeight: loaded.semi || loaded.fallbackSemi ? '' : '600 ',
    boldWeight: loaded.bold ? '' : '700 ',
  };
  return fonts;
}

function fontsFor(size, weight = 'regular') {
  const set = getFonts();
  if (!set) return null;
  if (weight === 'mono') return `${size}px ${set.mono}`;
  if (weight === 'bold') return `${set.boldWeight}${size}px ${set.bold}`;
  if (weight === 'semi') return `${set.semiWeight}${size}px ${set.semi}`;
  return `${size}px ${set.regular}`;
}

/* -------------------------------------------------------------------------- */
/* Drawing & text helpers                                                      */
/* -------------------------------------------------------------------------- */

function fit(ctx, value, maxWidth) {
  const text = String(value ?? '');
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}...`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.replace(/\s+$/, '')}...`;
}

function wrap(ctx, value, maxWidth, maxLines) {
  const paragraphs = String(value ?? '').split('\n');
  const lines = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (words.length === 0) {
      if (lines.length > 0) lines.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
    if (current && lines.length < maxLines) lines.push(current);
    if (lines.length >= maxLines) break;
  }

  if (lines.length === 0) return [];
  const kept = lines.slice(0, maxLines);
  const wanted = String(value ?? '').replace(/\s+/g, ' ').trim();
  const shown = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (wanted.length > shown.length) {
    kept[kept.length - 1] = fit(ctx, `${kept[kept.length - 1]}...`, maxWidth);
  }
  return kept;
}

function roundRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function badgeColors(tone = 'brand') {
  if (tone === 'ok' || tone === 'success') {
    return { bg: VC.okBg, border: VC.okBorder, text: VC.okText, dot: VC.okDot };
  }
  if (tone === 'warn' || tone === 'warning') {
    return { bg: VC.warnBg, border: VC.warnBorder, text: VC.warnText, dot: VC.warnDot };
  }
  if (tone === 'danger') {
    return { bg: VC.dangerBg, border: VC.dangerBorder, text: VC.dangerText, dot: VC.dangerDot };
  }
  if (tone === 'neutral' || tone === 'off') {
    return { bg: VC.white, border: VC.line, text: VC.muted, dot: VC.muted };
  }
  return { bg: VC.lavenderDeep, border: '#D9CCF7', text: VC.purple, dot: VC.purple };
}

function tileFill(mark = 'brand') {
  if (mark === 'danger') return { bg: VC.dangerDot, fg: VC.white };
  if (mark === 'warning') return { bg: VC.yellow, fg: VC.ink };
  if (mark === 'neutral') return { bg: VC.ink, fg: VC.white };
  return { bg: VC.purple, fg: VC.white };
}

/* -------------------------------------------------------------------------- */
/* Layout                                                                      */
/* -------------------------------------------------------------------------- */

function layout(ctx, spec) {
  if (!getFonts()) return null;

  const plan = {
    width: WIDTH,
    header: [],
    badge: null,
    metrics: [],
    groups: [],
    rows: [],
    pills: [],
  };

  // Status badge on top-right of header.
  let badgeReserved = 0;
  if (spec.badge && spec.badge.label) {
    ctx.font = fontsFor(15, 'semi');
    const label = String(spec.badge.label);
    const textW = ctx.measureText(label).width;
    const badgeW = Math.round(textW + 46);
    const badgeH = 38;
    plan.badge = {
      label,
      tone: spec.badge.tone ?? 'brand',
      x: WIDTH - PAD - badgeW,
      y: 38,
      width: badgeW,
      height: badgeH,
    };
    badgeReserved = badgeW + 20;
  }

  // Header text column.
  const headerTop = 36;
  const titleWidth = WIDTH - TEXT_X - PAD - badgeReserved;
  const fullHeaderWidth = WIDTH - TEXT_X - PAD;

  let textY = headerTop + 2;
  if (spec.eyebrow) {
    ctx.font = fontsFor(16, 'semi');
    plan.header.push({
      kind: 'eyebrow',
      lines: [fit(ctx, String(spec.eyebrow), titleWidth)],
      y: textY,
      lineHeight: 22,
    });
    textY += 26;
  }
  if (spec.title) {
    ctx.font = fontsFor(38, 'bold');
    const lines = wrap(ctx, spec.title, titleWidth, 2);
    plan.header.push({
      kind: 'title',
      lines,
      y: textY,
      lineHeight: 44,
    });
    textY += lines.length * 44 + 8;
  }
  if (spec.subtitle) {
    ctx.font = fontsFor(19, 'regular');
    const lines = wrap(ctx, spec.subtitle, fullHeaderWidth, 2);
    plan.header.push({
      kind: 'subtitle',
      lines,
      y: textY,
      lineHeight: 26,
    });
    textY += lines.length * 26;
  }

  const contentHeight = Math.max(TILE, textY - headerTop);
  plan.headerHeight = headerTop + contentHeight + 32;
  plan.tileY = Math.round(headerTop + (contentHeight - TILE) / 2);

  let y = plan.headerHeight + 28;

  // Metrics strip (2–4 key stat tiles).
  const metrics = Array.isArray(spec.metrics) ? spec.metrics.filter(Boolean).slice(0, 4) : [];
  if (metrics.length > 0) {
    const gap = 16;
    const avail = WIDTH - PAD * 2 - gap * (metrics.length - 1);
    const tileW = avail / metrics.length;
    const tileH = metrics.some((m) => m.detail) ? 114 : 92;

    metrics.forEach((m, idx) => {
      const mx = PAD + idx * (tileW + gap);
      ctx.font = fontsFor(15, 'semi');
      const label = fit(ctx, m.label ?? '', tileW - 36);
      ctx.font = fontsFor(m.smallValue ? 22 : 28, m.mono === false ? 'bold' : 'mono');
      const value = fit(ctx, m.value ?? '', tileW - 36);
      ctx.font = fontsFor(14, 'regular');
      const detail = m.detail ? fit(ctx, m.detail, tileW - 36) : null;

      plan.metrics.push({
        x: mx,
        y,
        width: tileW,
        height: tileH,
        label,
        value,
        detail,
        accent: m.accent ?? null,
        mono: m.mono !== false,
        smallValue: Boolean(m.smallValue),
      });
    });

    y += tileH + 22;
  }

  // Grouped detail panels (1- or 2-column).
  const groups = Array.isArray(spec.groups) ? spec.groups.filter((g) => g && Array.isArray(g.rows)) : [];
  if (groups.length > 0) {
    const twoCol = spec.groupColumns === 2 && groups.length >= 2;
    const colGap = 18;
    const fullW = WIDTH - PAD * 2;
    const colW = twoCol ? (fullW - colGap) / 2 : fullW;

    const measureGroup = (group, width) => {
      const innerPad = 22;
      const innerW = width - innerPad * 2;
      let gy = 0;
      const measuredRows = [];

      if (group.title) {
        gy += 44; // header + divider
      } else {
        gy += 14;
      }

      if (group.rows.length === 0 && group.empty) {
        ctx.font = fontsFor(16, 'regular');
        measuredRows.push({ empty: fit(ctx, group.empty, innerW), yOffset: gy, height: 32 });
        gy += 44;
      } else {
        const labelColW = twoCol ? Math.round(innerW * 0.42) : Math.round(innerW * 0.28);
        const valColW = innerW - labelColW - 14;

        group.rows.forEach((row, idx) => {
          if (!row) return;
          const isMono = Boolean(row.mono);
          ctx.font = fontsFor(15, 'regular');
          const labelLines = row.label ? wrap(ctx, row.label, labelColW, 2) : [];
          ctx.font = fontsFor(16, isMono ? 'mono' : 'semi');
          const valueLines = wrap(ctx, row.value ?? '', row.label ? valColW : innerW, 2);
          const rowH = Math.max(labelLines.length * 22, valueLines.length * 23, 24);
          measuredRows.push({
            labelLines,
            valueLines,
            mono: isMono,
            tone: row.tone ?? null,
            yOffset: gy,
            height: rowH,
            dividerAfter: idx < group.rows.length - 1,
          });
          gy += rowH + (idx < group.rows.length - 1 ? 22 : 16);
        });
      }

      return {
        title: group.title ?? null,
        width,
        height: gy,
        innerPad,
        rows: measuredRows,
      };
    };

    if (twoCol) {
      for (let i = 0; i < groups.length; i += 2) {
        const left = measureGroup(groups[i], colW);
        const right = groups[i + 1] ? measureGroup(groups[i + 1], colW) : null;
        const rowH = Math.max(left.height, right ? right.height : 0);
        left.x = PAD;
        left.y = y;
        left.height = rowH;
        plan.groups.push(left);
        if (right) {
          right.x = PAD + colW + colGap;
          right.y = y;
          right.height = rowH;
          plan.groups.push(right);
        }
        y += rowH + 22;
      }
    } else {
      for (const group of groups) {
        const measured = measureGroup(group, fullW);
        measured.x = PAD;
        measured.y = y;
        plan.groups.push(measured);
        y += measured.height + 22;
      }
    }
  }

  // Fallback flat rows (used by permcheck, servers, preview, etc.).
  const rows = Array.isArray(spec.rows) ? spec.rows.filter((r) => r && r.label) : [];
  if (groups.length === 0 && rows.length > 0) {
    const boxW = WIDTH - PAD * 2;
    const innerPad = 24;
    const labelColW = 260;
    const valColW = boxW - innerPad * 2 - labelColW - 16;
    const boxY = y;
    let ry = boxY + 18;

    rows.forEach((row, idx) => {
      if (!spec.compact) {
        ctx.font = fontsFor(16, 'regular');
        const labelLines = wrap(ctx, row.label, labelColW, 2);
        ctx.font = fontsFor(17, 'semi');
        const valueLines = wrap(ctx, row.value ?? '', valColW, 3);
        const h = Math.max(labelLines.length * 22, valueLines.length * 24, 24);
        plan.rows.push({
          labelLines,
          valueLines,
          y: ry,
          height: h,
          dividerAfter: idx < rows.length - 1,
        });
        ry += h + (idx < rows.length - 1 ? 22 : 18);
      } else {
        ctx.font = fontsFor(17, 'semi');
        const valueLines = wrap(ctx, row.value ?? '', boxW - innerPad * 2, 3);
        const h = Math.max(24, valueLines.length * 24);
        plan.rows.push({
          labelLines: [],
          valueLines,
          y: ry,
          height: h,
          dividerAfter: idx < rows.length - 1,
        });
        ry += h + (idx < rows.length - 1 ? 22 : 18);
      }
    });

    plan.rowsBox = { x: PAD, y: boxY, width: boxW, height: ry - boxY };
    y = ry + 22;
  }

  // Bottom pills + brand signature.
  const pills = (Array.isArray(spec.pills) ? spec.pills : []).filter(Boolean);
  if (pills.length > 0 || spec.footer !== false) {
    ctx.font = fontsFor(15, 'semi');
    const pillH = 38;
    const gap = 10;
    const brandReserve = 150;
    const maxX = WIDTH - PAD - brandReserve;
    let px = PAD;
    let py = y + 2;

    for (const item of pills) {
      const label = typeof item === 'string' ? item : String(item.label ?? '');
      const accent = typeof item === 'object' && item ? item.accent ?? null : null;
      if (!label) continue;
      const pillW = Math.min(maxX - PAD, Math.ceil(ctx.measureText(label).width) + 36);
      if (px + pillW > maxX && px > PAD) {
        px = PAD;
        py += pillH + gap;
      }
      plan.pills.push({
        label: fit(ctx, label, pillW - 32),
        accent,
        x: px,
        y: py,
        width: pillW,
        height: pillH,
      });
      px += pillW + gap;
    }

    plan.footerY = pills.length > 0 ? py + Math.round(pillH / 2) : y + 18;
    y = (pills.length > 0 ? py + pillH : y + 36) + 34;
  } else {
    y += 16;
  }

  plan.height = Math.max(260, Math.round(y));
  return plan;
}

/* -------------------------------------------------------------------------- */
/* Drawing                                                                     */
/* -------------------------------------------------------------------------- */

function drawCard(canvasLib, spec) {
  const probe = canvasLib.createCanvas(16, 16).getContext('2d');
  const plan = layout(probe, spec);
  if (!plan) return null;

  const canvas = canvasLib.createCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');

  // Outer card surface clipped to rounded corners.
  roundRect(ctx, 0, 0, plan.width, plan.height, 28);
  ctx.save();
  ctx.clip();

  ctx.fillStyle = VC.white;
  ctx.fillRect(0, 0, plan.width, plan.height);

  // Pale lavender top header band.
  ctx.fillStyle = VC.lavender;
  ctx.fillRect(0, 0, plan.width, plan.headerHeight);

  // Subtle 1.5px divider below header band.
  ctx.strokeStyle = VC.line;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, plan.headerHeight);
  ctx.lineTo(plan.width, plan.headerHeight);
  ctx.stroke();

  ctx.restore();

  // Outer hairline border.
  ctx.strokeStyle = VC.line;
  ctx.lineWidth = 2;
  roundRect(ctx, 1, 1, plan.width - 2, plan.height - 2, 28);
  ctx.stroke();

  // Left brand/state tile.
  const tileColors = tileFill(spec.mark ?? 'brand');
  roundRect(ctx, PAD, plan.tileY, TILE, TILE, TILE_RADIUS);
  ctx.fillStyle = tileColors.bg;
  ctx.fill();

  ctx.save();
  ctx.translate(PAD + TILE / 2 - 128, plan.tileY + TILE / 2 - 128);
  drawStateGlyph(ctx, spec.mark ?? 'brand', TILE * 0.56, 128, tileColors.fg);
  ctx.restore();

  // Header typography.
  ctx.textBaseline = 'top';
  for (const block of plan.header) {
    if (block.kind === 'eyebrow') {
      ctx.fillStyle = VC.purple;
      ctx.font = fontsFor(16, 'semi');
    } else if (block.kind === 'title') {
      ctx.fillStyle = VC.ink;
      ctx.font = fontsFor(38, 'bold');
    } else {
      ctx.fillStyle = VC.muted;
      ctx.font = fontsFor(19, 'regular');
    }
    block.lines.forEach((line, index) => {
      ctx.fillText(line, TEXT_X, block.y + index * block.lineHeight);
    });
  }

  // Header status badge pill.
  if (plan.badge) {
    const b = plan.badge;
    const palette = badgeColors(b.tone);
    roundRect(ctx, b.x, b.y, b.width, b.height, b.height / 2);
    ctx.fillStyle = palette.bg;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(b.x + 17, b.y + b.height / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.dot;
    ctx.fill();

    ctx.fillStyle = palette.text;
    ctx.font = fontsFor(15, 'semi');
    ctx.textBaseline = 'middle';
    ctx.fillText(b.label, b.x + 29, b.y + b.height / 2 + 0.5);
    ctx.textBaseline = 'top';
  }

  // Hero metrics strip.
  for (const m of plan.metrics) {
    const isPurple = m.accent === 'purple';
    const isYellow = m.accent === 'yellow';
    roundRect(ctx, m.x, m.y, m.width, m.height, 18);
    ctx.fillStyle = isPurple ? VC.lavenderDeep : isYellow ? VC.yellowSoft : VC.lavender;
    ctx.fill();
    ctx.strokeStyle = isPurple ? VC.purple : isYellow ? VC.yellow : VC.line;
    ctx.lineWidth = isPurple || isYellow ? 2 : 1.5;
    ctx.stroke();

    ctx.fillStyle = VC.muted;
    ctx.font = fontsFor(15, 'semi');
    ctx.fillText(m.label, m.x + 18, m.y + 16);

    ctx.fillStyle = isPurple ? VC.purple : VC.ink;
    ctx.font = fontsFor(m.smallValue ? 22 : 28, m.mono ? 'mono' : 'bold');
    ctx.fillText(m.value, m.x + 18, m.y + 42);

    if (m.detail) {
      ctx.fillStyle = VC.muted;
      ctx.font = fontsFor(14, 'regular');
      ctx.fillText(m.detail, m.x + 18, m.y + 80);
    }
  }

  // Grouped detail panels.
  for (const g of plan.groups) {
    roundRect(ctx, g.x, g.y, g.width, g.height, 18);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.strokeStyle = VC.line;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const innerX = g.x + g.innerPad;
    const innerW = g.width - g.innerPad * 2;

    if (g.title) {
      ctx.fillStyle = VC.purple;
      ctx.font = fontsFor(15, 'semi');
      ctx.fillText(g.title, innerX, g.y + 15);

      ctx.strokeStyle = VC.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(innerX, g.y + 42);
      ctx.lineTo(innerX + innerW, g.y + 42);
      ctx.stroke();
    }

    const baseOffset = g.title ? 14 : 0;
    const twoCol = spec.groupColumns === 2 && plan.groups.length >= 2;
    const labelColW = twoCol ? Math.round(innerW * 0.42) : Math.round(innerW * 0.28);
    const valX = innerX + labelColW + 14;

    for (const row of g.rows) {
      const ry = g.y + row.yOffset + baseOffset;
      if (row.empty) {
        ctx.fillStyle = VC.muted;
        ctx.font = fontsFor(16, 'regular');
        ctx.fillText(row.empty, innerX, ry);
        continue;
      }

      if (row.labelLines.length > 0) {
        ctx.fillStyle = VC.muted;
        ctx.font = fontsFor(15, 'regular');
        row.labelLines.forEach((line, idx) => ctx.fillText(line, innerX, ry + idx * 22));
      }

      const vx = row.labelLines.length > 0 ? valX : innerX;
      ctx.fillStyle = row.tone === 'ok'
        ? VC.okText
        : row.tone === 'warn'
          ? VC.warnText
          : row.tone === 'danger'
            ? VC.dangerText
            : row.tone === 'muted'
              ? VC.muted
              : row.tone === 'purple'
                ? VC.purple
                : VC.ink;
      ctx.font = fontsFor(16, row.mono ? 'mono' : 'semi');
      row.valueLines.forEach((line, idx) => ctx.fillText(line, vx, ry + idx * 23));

      if (row.dividerAfter) {
        const lineY = ry + row.height + 10;
        ctx.strokeStyle = VC.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(innerX, lineY);
        ctx.lineTo(innerX + innerW, lineY);
        ctx.stroke();
      }
    }
  }

  // Fallback rows box.
  if (plan.rowsBox) {
    const b = plan.rowsBox;
    roundRect(ctx, b.x, b.y, b.width, b.height, 18);
    ctx.fillStyle = VC.white;
    ctx.fill();
    ctx.strokeStyle = VC.line;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const innerX = b.x + 24;
    const innerW = b.width - 48;
    const valX = innerX + 260 + 16;

    for (const row of plan.rows) {
      if (row.labelLines.length > 0) {
        ctx.fillStyle = VC.muted;
        ctx.font = fontsFor(16, 'regular');
        row.labelLines.forEach((line, idx) => ctx.fillText(line, innerX, row.y + idx * 22));
      }

      ctx.fillStyle = VC.ink;
      ctx.font = fontsFor(17, 'semi');
      const vx = row.labelLines.length > 0 ? valX : innerX;
      row.valueLines.forEach((line, idx) => ctx.fillText(line, vx, row.y + idx * 24));

      if (row.dividerAfter) {
        const lineY = row.y + row.height + 10;
        ctx.strokeStyle = VC.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(innerX, lineY);
        ctx.lineTo(innerX + innerW, lineY);
        ctx.stroke();
      }
    }
  }

  // Pills + Victus Security signature.
  ctx.textBaseline = 'middle';
  ctx.font = fontsFor(15, 'semi');
  for (const pill of plan.pills) {
    const isPurple = pill.accent === 'purple';
    const isYellow = pill.accent === 'yellow';
    roundRect(ctx, pill.x, pill.y, pill.width, pill.height, pill.height / 2);
    ctx.fillStyle = isPurple ? VC.lavenderDeep : isYellow ? VC.yellow : VC.lavender;
    ctx.fill();
    ctx.strokeStyle = isPurple ? '#D9CCF7' : isYellow ? VC.yellow : VC.line;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = isPurple ? VC.purple : VC.ink;
    ctx.fillText(pill.label, pill.x + 16, pill.y + pill.height / 2 + 0.5);
  }

  if (plan.footerY) {
    ctx.fillStyle = VC.muted;
    ctx.font = fontsFor(15, 'semi');
    const sig = 'Victus Security';
    const sigW = ctx.measureText(sig).width;
    ctx.fillText(sig, WIDTH - PAD - sigW, plan.footerY + 0.5);
  }

  return canvas.toBuffer('image/png');
}

const cache = new Map();

/**
 * Render one card.
 * @param {object} spec
 * @returns {{ buffer: Buffer, name: string } | null} null when it cannot render
 */
function renderCard(spec) {
  if (!spec || (!spec.title && !spec.eyebrow)) return null;
  const key = crypto.createHash('sha1').update(JSON.stringify(spec)).digest('hex');
  if (cache.has(key)) return cache.get(key);

  let result = null;
  try {
    const canvasLib = getCanvas();
    const set = getFonts();
    if (canvasLib && set) {
      const buffer = drawCard(canvasLib, spec);
      if (buffer && buffer.length > 0) {
        result = { buffer, name: `victus-card-${key.slice(0, 12)}.png` };
      }
    }
  } catch (err) {
    console.warn(`[card] Could not render a card: ${err.message}`);
  }

  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, result);
  return result;
}

module.exports = { renderCard, CARD_WIDTH: WIDTH };
