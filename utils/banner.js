'use strict';

/**
 * Canvas-rendered Victus Guard art, in one neutral palette.
 *
 * The bot draws its own headers and marks instead of shipping binary art:
 *   - a wide banner with the wordmark and the Victus "V" mark
 *   - a square mark with a quiet glyph for the panel state
 *
 * No colour is used apart from ink, paper and white, so the art matches the
 * monochrome Components V2 panels. Rendering is lazy and cached per variant.
 * If @napi-rs/canvas cannot load (unsupported platform) every function returns
 * null and the UI falls back to text-only panels.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HEX } = require('./theme');

const BANNER_WIDTH = 1200;
const BANNER_HEIGHT = 240;
const BADGE_SIZE = 256;
const HAIRLINE = 2;

let canvasLib;
let canvasUnavailable = false;
let fontFamily;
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

/** Resolve a usable font family once: bundled asset first, then system fonts. */
function resolveFont(lib) {
  if (fontFamily !== undefined) return fontFamily;
  const { GlobalFonts } = lib;
  try {
    const dir = path.join(__dirname, '..', 'assets', 'fonts');
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        if (!/\.(ttf|otf)$/i.test(name)) continue;
        if (GlobalFonts.registerFromPath(path.join(dir, name), 'VictusBanner')) {
          fontFamily = 'VictusBanner';
          return fontFamily;
        }
      }
    }
  } catch {
    // Fall through to system fonts.
  }
  for (const family of ['Bricolage Grotesque', 'Inter', 'Segoe UI', 'Arial', 'Helvetica', 'DejaVu Sans', 'Liberation Sans']) {
    try {
      if (GlobalFonts.has(family)) {
        fontFamily = family;
        return fontFamily;
      }
    } catch {
      // Ignore and keep looking.
    }
  }
  fontFamily = null;
  return fontFamily;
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

/** Quiet state glyphs, drawn with the same weight as the V. */
function drawGlyph(ctx, variant, size) {
  const center = BADGE_SIZE / 2;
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

  const family = resolveFont(lib);
  if (family) {
    ctx.fillStyle = HEX.ink;
    ctx.font = `bold 68px "${family}", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('VICTUS', 72, 128);

    ctx.fillStyle = HEX.muted;
    ctx.font = `500 24px "${family}", sans-serif`;
    ctx.fillText('S E C U R I T Y', 76, 172);
  } else {
    // No usable font: keep a confident composition without text.
    roundRect(ctx, 72, 90, 300, 18, 9);
    ctx.fillStyle = HEX.ink;
    ctx.fill();
    roundRect(ctx, 76, 136, 176, 12, 6);
    ctx.fillStyle = HEX.muted;
    ctx.fill();
  }

  // The mark on the right: an ink tile with the V cut out in paper.
  const tile = 128;
  const tileX = BANNER_WIDTH - 72 - tile;
  const tileY = (BANNER_HEIGHT - tile) / 2;
  roundRect(ctx, tileX, tileY, tile, tile, 26);
  ctx.fillStyle = HEX.ink;
  ctx.fill();
  drawV(ctx, tileX + tile / 2, tileY + tile / 2 + 6, 62, 12, HEX.paper);

  // One quiet rule under the wordmark.
  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = HAIRLINE;
  ctx.beginPath();
  ctx.moveTo(72, 196);
  ctx.lineTo(360, 196);
  ctx.stroke();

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

  drawGlyph(ctx, variant, 120);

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

module.exports = { renderBanner, renderBadge, BANNER_WIDTH, BANNER_HEIGHT, BADGE_SIZE };
