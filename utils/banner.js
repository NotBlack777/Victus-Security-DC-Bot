'use strict';

/**
 * Canvas-rendered Victus Guard art — Victus Cloud palette edition.
 *
 * The art is drawn from vector geometry only. No font file and no system font
 * is needed, so the wordmark and the state marks look identical on every host:
 *   - a wide banner with the "VICTUS / SECURITY" wordmark and state tile
 *   - a square badge with a crisp state glyph
 *
 * Rendering is lazy and cached per variant. If @napi-rs/canvas cannot load,
 * every function returns null so the UI falls back to text-only panels.
 */

const VC = {
  white: '#FFFFFF',
  lavender: '#F5F1FF',
  lavenderDeep: '#EDE7FA',
  ink: '#17131F',
  purple: '#5B2ACB',
  yellow: '#F4C84B',
  line: '#E8E1F2',
  muted: '#68616F',
  ok: '#16A34A',
  danger: '#DC2626',
  dangerBg: '#FEF2F2',
  dangerLine: '#FECACA',
};

const BANNER_WIDTH = 1200;
const BANNER_HEIGHT = 240;
const BADGE_SIZE = 256;
const HAIRLINE = 2;

/**
 * Stroke alphabet for the wordmark. Each glyph is a list of polylines inside
 * a 1x1 box, with y pointing down, so it scales cleanly to any size.
 */
const GLYPHS = {
  V: [[[0, 0], [0.5, 1], [1, 0]]],
  I: [[[0.5, 0], [0.5, 1]]],
  C: [[[1, 0.07], [0.86, 0], [0.14, 0], [0, 0.12], [0, 0.88], [0.14, 1], [0.86, 1], [1, 0.93]]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  U: [[[0, 0], [0, 0.88], [0.14, 1], [0.86, 1], [1, 0.88], [1, 0]]],
  S: [[[1, 0.08], [0.86, 0], [0.14, 0], [0, 0.12], [0, 0.38], [0.14, 0.5], [0.86, 0.5], [1, 0.62], [1, 0.88], [0.86, 1], [0.14, 1], [0, 0.92]]],
  E: [[[1, 0], [0, 0], [0, 1], [1, 1]], [[0, 0.5], [0.78, 0.5]]],
  R: [[[0, 1], [0, 0], [0.86, 0], [1, 0.12], [1, 0.38], [0.86, 0.5], [0, 0.5]], [[0.45, 0.5], [1, 1]]],
  Y: [[[0, 0], [0.5, 0.5], [1, 0]], [[0.5, 0.5], [0.5, 1]]],
};

const LETTER_RATIO = 0.72;

let canvasLib;
let canvasUnavailable = false;
const cache = new Map();

function getCanvas() {
  if (canvasLib) return canvasLib;
  if (canvasUnavailable) return null;
  try {
    canvasLib = require('@napi-rs/canvas');
  } catch (err) {
    canvasUnavailable = true;
    console.warn(`[banner] Canvas rendering disabled (${err.message}).`);
  }
  return canvasLib;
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

function drawGlyphLetter(ctx, char, x, y, w, h, color, weight) {
  const strokes = GLYPHS[char];
  if (!strokes) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = weight;
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  for (const stroke of strokes) {
    ctx.beginPath();
    ctx.moveTo(x + stroke[0][0] * w, y + stroke[0][1] * h);
    for (let i = 1; i < stroke.length; i += 1) {
      ctx.lineTo(x + stroke[i][0] * w, y + stroke[i][1] * h);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawWord(ctx, word, x, y, height, tracking, color, weight) {
  const letterWidth = height * LETTER_RATIO;
  let cursor = x;
  for (const char of word) {
    drawGlyphLetter(ctx, char, cursor, y, letterWidth, height, color, weight);
    cursor += letterWidth + tracking;
  }
  return cursor - tracking - x;
}

function drawV(ctx, cx, cy, size, lineWidth, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(cx - size / 2, cy - size / 2);
  ctx.lineTo(cx, cy + size / 2);
  ctx.lineTo(cx + size / 2, cy - size / 2);
  ctx.stroke();
  ctx.restore();
}

function drawShield(ctx, cx, cy, size, lineWidth, color) {
  const w = size * 0.84;
  const h = size;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy - h / 2);
  ctx.lineTo(cx + w / 2, cy - h * 0.3);
  ctx.lineTo(cx + w / 2, cy + h * 0.06);
  ctx.quadraticCurveTo(cx + w / 2, cy + h * 0.38, cx, cy + h / 2);
  ctx.quadraticCurveTo(cx - w / 2, cy + h * 0.38, cx - w / 2, cy + h * 0.06);
  ctx.lineTo(cx - w / 2, cy - h * 0.3);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

/**
 * State glyphs drawn in vector geometry.
 * @param {number} size glyph size in pixels
 * @param {number} [center] centre of the glyph in pixels; badges use their middle
 * @param {string} [color] stroke/fill color
 */
function drawStateGlyph(ctx, variant, size, center = BADGE_SIZE / 2, color = VC.white) {
  const half = size / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (variant === 'success') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.78, center + half * 0.05);
    ctx.lineTo(center - half * 0.16, center + half * 0.62);
    ctx.lineTo(center + half * 0.82, center - half * 0.58);
    ctx.stroke();
  } else if (variant === 'danger') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.68, center - half * 0.68);
    ctx.lineTo(center + half * 0.68, center + half * 0.68);
    ctx.moveTo(center + half * 0.68, center - half * 0.68);
    ctx.lineTo(center - half * 0.68, center + half * 0.68);
    ctx.stroke();
  } else if (variant === 'warning') {
    ctx.beginPath();
    ctx.moveTo(center, center - half * 0.76);
    ctx.lineTo(center, center + half * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(center, center + half * 0.68, 10, 0, Math.PI * 2);
    ctx.fill();
  } else if (variant === 'info') {
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(center, center, half * 0.88, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(center, center - half * 0.36, 8.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(center, center - half * 0.04);
    ctx.lineTo(center, center + half * 0.48);
    ctx.stroke();
  } else if (variant === 'neutral') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.72, center);
    ctx.lineTo(center + half * 0.72, center);
    ctx.stroke();
  } else {
    drawShield(ctx, center, center, size * 0.94, 15, color);
  }
  ctx.restore();
}

function drawBannerCanvas(variant = 'brand') {
  const lib = getCanvas();
  if (!lib) return null;

  const isDanger = variant === 'danger';
  const isTrap = variant === 'trap';

  const bg = isDanger ? VC.dangerBg : VC.lavender;
  const border = isDanger ? VC.dangerLine : VC.line;
  const accent = isDanger ? VC.danger : VC.purple;

  const canvas = lib.createCanvas(BANNER_WIDTH, BANNER_HEIGHT);
  const ctx = canvas.getContext('2d');

  // Rounded banner container.
  roundRect(ctx, 0, 0, BANNER_WIDTH, BANNER_HEIGHT, 24);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, BANNER_WIDTH, BANNER_HEIGHT);

  // Subtle architectural left accent stripe inside the clip.
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 10, BANNER_HEIGHT);
  ctx.restore();

  // Crisp outer border.
  ctx.strokeStyle = border;
  ctx.lineWidth = HAIRLINE;
  roundRect(ctx, 1, 1, BANNER_WIDTH - 2, BANNER_HEIGHT - 2, 24);
  ctx.stroke();

  // Wordmark in near-black (#17131F) for crisp contrast.
  const wordWidth = drawWord(ctx, 'VICTUS', 72, 66, 62, 16, VC.ink, 11);

  // Divider bar in brand purple (or danger red) + sparse warm yellow tip for trap.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(72, 156);
  ctx.lineTo(72 + Math.max(wordWidth, 120), 156);
  ctx.stroke();

  if (isTrap) {
    ctx.strokeStyle = VC.yellow;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(72, 156);
    ctx.lineTo(132, 156);
    ctx.stroke();
  }

  drawWord(ctx, 'SECURITY', 74, 174, 14, 10, VC.muted, 3.5);

  // Right-side brand/state tile.
  const tile = 132;
  const tileX = BANNER_WIDTH - 68 - tile;
  const tileY = (BANNER_HEIGHT - tile) / 2;
  roundRect(ctx, tileX, tileY, tile, tile, 28);
  ctx.fillStyle = accent;
  ctx.fill();

  const cx = tileX + tile / 2;
  const cy = tileY + tile / 2;
  if (isDanger) {
    ctx.save();
    ctx.translate(cx - 128, cy - 128);
    drawStateGlyph(ctx, 'danger', 64, 128, VC.white);
    ctx.restore();
  } else if (isTrap) {
    drawShield(ctx, cx, cy, 66, 9, VC.white);
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fillStyle = VC.yellow;
    ctx.fill();
  } else {
    drawShield(ctx, cx, cy, 66, 9, VC.white);
    ctx.save();
    ctx.strokeStyle = VC.yellow;
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy + 2);
    ctx.lineTo(cx - 4, cy + 12);
    ctx.lineTo(cx + 15, cy - 10);
    ctx.stroke();
    ctx.restore();
  }

  return canvas.toBuffer('image/png');
}

function drawBadgeCanvas(variant) {
  const lib = getCanvas();
  if (!lib) return null;

  const canvas = lib.createCanvas(BADGE_SIZE, BADGE_SIZE);
  const ctx = canvas.getContext('2d');

  let bg = VC.purple;
  let fg = VC.white;
  let border = null;

  if (variant === 'success') {
    bg = VC.ok;
    fg = VC.white;
  } else if (variant === 'warning') {
    bg = VC.yellow;
    fg = VC.ink;
  } else if (variant === 'danger') {
    bg = VC.danger;
    fg = VC.white;
  } else if (variant === 'info') {
    bg = VC.lavenderDeep;
    fg = VC.purple;
    border = '#D9CCF7';
  } else if (variant === 'neutral') {
    bg = VC.lavender;
    fg = VC.muted;
    border = VC.line;
  }

  roundRect(ctx, 0, 0, BADGE_SIZE, BADGE_SIZE, 56);
  ctx.fillStyle = bg;
  ctx.fill();

  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 8;
    roundRect(ctx, 4, 4, BADGE_SIZE - 8, BADGE_SIZE - 8, 52);
    ctx.stroke();
  }

  drawStateGlyph(ctx, variant, 120, BADGE_SIZE / 2, fg);

  return canvas.toBuffer('image/png');
}

/** @returns {{ buffer: Buffer, name: string } | null} */
function renderBanner(variant = 'brand') {
  return render('banner', variant, () => drawBannerCanvas(variant));
}

/** @returns {{ buffer: Buffer, name: string } | null} */
function renderBadge(variant = 'brand') {
  return render('badge', variant, () => drawBadgeCanvas(variant));
}

function render(kind, variant, draw) {
  const key = `${kind}:${variant}`;
  if (cache.has(key)) return cache.get(key);
  let result = null;
  try {
    const buffer = draw(variant);
    if (buffer && buffer.length > 0) {
      result = { buffer, name: `victus-${kind}-${variant}.png` };
    }
  } catch (err) {
    console.warn(`[banner] Could not render ${key}: ${err.message}`);
  }
  cache.set(key, result);
  return result;
}

module.exports = { renderBanner, renderBadge, drawStateGlyph, BANNER_WIDTH, BANNER_HEIGHT, BADGE_SIZE };
