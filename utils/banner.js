'use strict';

/**
 * Canvas-rendered Victus Guard art, in one neutral palette.
 *
 * The art is drawn from vector geometry only. No font file and no system font
 * is needed, so the wordmark and the state marks look identical on every host:
 *   - a wide banner with the "VICTUS / SECURITY" wordmark and the V mark
 *   - a square mark with a quiet glyph for the panel state
 *
 * Only ink, paper and white are used. Rendering is lazy and cached per variant.
 * If @napi-rs/canvas cannot load (unsupported platform) every function returns
 * null, so the UI falls back to text-only panels and never attaches a broken
 * image.
 */

const { HEX } = require('./theme');

const BANNER_WIDTH = 1200;
const BANNER_HEIGHT = 240;
const BADGE_SIZE = 256;
const HAIRLINE = 2;

/**
 * A small stroke alphabet for the wordmark. Each glyph is a list of polylines
 * inside a 1x1 box, with y pointing down, so it scales to any size.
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

/** Draw one glyph of the stroke alphabet inside a w x h box. */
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

/**
 * Draw a word with the stroke alphabet.
 * @returns {number} the width of the drawn word in pixels
 */
function drawWord(ctx, word, x, y, height, tracking, color, weight) {
  const letterWidth = height * LETTER_RATIO;
  let cursor = x;
  for (const char of word) {
    drawGlyphLetter(ctx, char, cursor, y, letterWidth, height, color, weight);
    cursor += letterWidth + tracking;
  }
  return cursor - tracking - x;
}

/** The Victus "V": two clean strokes, no fill. */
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

/**
 * Quiet state glyphs, drawn with the same weight as the V.
 * @param {number} size glyph size in pixels
 * @param {number} [center] centre of the glyph in pixels; badges use their middle
 */
function drawStateGlyph(ctx, variant, size, center = BADGE_SIZE / 2) {
  const half = size / 2;
  ctx.save();
  ctx.strokeStyle = HEX.white;
  ctx.lineWidth = 18;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (variant === 'success') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.8, center + half * 0.05);
    ctx.lineTo(center - half * 0.15, center + half * 0.65);
    ctx.lineTo(center + half * 0.85, center - half * 0.6);
    ctx.stroke();
  } else if (variant === 'danger') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.7, center - half * 0.7);
    ctx.lineTo(center + half * 0.7, center + half * 0.7);
    ctx.moveTo(center + half * 0.7, center - half * 0.7);
    ctx.lineTo(center - half * 0.7, center + half * 0.7);
    ctx.stroke();
  } else if (variant === 'warning') {
    ctx.beginPath();
    ctx.moveTo(center, center - half * 0.8);
    ctx.lineTo(center, center + half * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(center, center + half * 0.7, 10, 0, Math.PI * 2);
    ctx.fillStyle = HEX.white;
    ctx.fill();
  } else if (variant === 'info') {
    ctx.beginPath();
    ctx.arc(center, center - half * 0.55, 10, 0, Math.PI * 2);
    ctx.fillStyle = HEX.white;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(center, center - half * 0.15);
    ctx.lineTo(center, center + half * 0.75);
    ctx.stroke();
  } else if (variant === 'neutral') {
    ctx.beginPath();
    ctx.moveTo(center - half * 0.75, center);
    ctx.lineTo(center + half * 0.75, center);
    ctx.stroke();
  } else {
    drawV(ctx, center, center, size * 0.92, 20, HEX.white);
  }
  ctx.restore();
}

function drawBannerCanvas() {
  const lib = getCanvas();
  if (!lib) return null;

  const canvas = lib.createCanvas(BANNER_WIDTH, BANNER_HEIGHT);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = HEX.paper;
  ctx.fillRect(0, 0, BANNER_WIDTH, BANNER_HEIGHT);

  // Hairline frame: structure without colour.
  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = HAIRLINE;
  roundRect(ctx, 1, 1, BANNER_WIDTH - 2, BANNER_HEIGHT - 2, 0);
  ctx.stroke();

  // Wordmark, drawn as geometry so every host shows the same shape.
  const wordWidth = drawWord(ctx, 'VICTUS', 72, 76, 62, 16, HEX.ink, 11);

  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = HAIRLINE;
  ctx.beginPath();
  ctx.moveTo(72, 168);
  ctx.lineTo(72 + Math.max(wordWidth, 120), 168);
  ctx.stroke();

  drawWord(ctx, 'SECURITY', 74, 186, 14, 10, HEX.muted, 4);

  // The mark on the right: an ink tile with the V cut out in paper.
  const tile = 128;
  const tileX = BANNER_WIDTH - 72 - tile;
  const tileY = (BANNER_HEIGHT - tile) / 2;
  roundRect(ctx, tileX, tileY, tile, tile, 26);
  ctx.fillStyle = HEX.ink;
  ctx.fill();
  drawV(ctx, tileX + tile / 2, tileY + tile / 2 + 6, 62, 12, HEX.paper);

  return canvas.toBuffer('image/png');
}

function drawBadgeCanvas(variant) {
  const lib = getCanvas();
  if (!lib) return null;

  const canvas = lib.createCanvas(BADGE_SIZE, BADGE_SIZE);
  const ctx = canvas.getContext('2d');

  roundRect(ctx, 0, 0, BADGE_SIZE, BADGE_SIZE, 60);
  ctx.fillStyle = HEX.ink;
  ctx.fill();

  drawStateGlyph(ctx, variant, 120);

  return canvas.toBuffer('image/png');
}

/** @returns {{ buffer: Buffer, name: string } | null} */
function renderBanner(variant = 'brand') {
  return render('banner', variant, drawBannerCanvas);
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
