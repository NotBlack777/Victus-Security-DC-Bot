'use strict';

/**
 * Canvas-rendered Victus banners.
 *
 * The bot draws its own header banners and status badges instead of shipping
 * binary art, so every accent color stays in sync with utils/theme.js and the
 * output stays crisp at any size. Rendering is lazy and cached per variant.
 *
 * If @napi-rs/canvas cannot load (unsupported platform) every function returns
 * null and the UI simply falls back to text-only Components V2 panels.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HEX } = require('./theme');

const BANNER_WIDTH = 1200;
const BANNER_HEIGHT = 240;
const BADGE_SIZE = 256;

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

function accentFor(variant) {
  return HEX[variant] ?? HEX.brand;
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

function drawDotGrid(ctx, w, h, accent) {
  ctx.save();
  ctx.globalAlpha = 0.10;
  ctx.fillStyle = accent;
  for (let x = 22; x < w; x += 30) {
    for (let y = 22; y < h; y += 30) {
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.restore();
}

function drawRack(ctx, x, y, width, height, accent) {
  roundRect(ctx, x, y, width, height, 6);
  ctx.fillStyle = HEX.lavender;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = HEX.line;
  ctx.stroke();

  // Two activity lights.
  const lightY = y + height / 2 - 3;
  roundRect(ctx, x + width - 34, lightY, 6, 6, 3);
  ctx.fillStyle = accent;
  ctx.fill();
  roundRect(ctx, x + width - 20, lightY, 6, 6, 3);
  ctx.fillStyle = HEX.yellow;
  ctx.fill();

  // Blade divider line.
  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + 14, y + height / 2);
  ctx.lineTo(x + width - 48, y + height / 2);
  ctx.stroke();
}

function drawBannerCanvas(variant) {
  const lib = getCanvas();
  if (!lib) return null;
  const accent = accentFor(variant);

  const canvas = lib.createCanvas(BANNER_WIDTH, BANNER_HEIGHT);
  const ctx = canvas.getContext('2d');

  // Pale lavender base with a soft light wash.
  const bg = ctx.createLinearGradient(0, 0, BANNER_WIDTH, BANNER_HEIGHT);
  bg.addColorStop(0, HEX.lavender);
  bg.addColorStop(1, HEX.white);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, BANNER_WIDTH, BANNER_HEIGHT);

  drawDotGrid(ctx, BANNER_WIDTH, BANNER_HEIGHT, accent);

  // Floating white card.
  ctx.save();
  ctx.shadowColor = 'rgba(23, 19, 31, 0.10)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 10;
  roundRect(ctx, 36, 36, BANNER_WIDTH - 72, BANNER_HEIGHT - 72, 26);
  ctx.fillStyle = HEX.white;
  ctx.fill();
  ctx.restore();

  // Accent bar.
  roundRect(ctx, 64, 64, 12, BANNER_HEIGHT - 128, 6);
  ctx.fillStyle = accent;
  ctx.fill();

  const family = resolveFont(lib);
  if (family) {
    ctx.fillStyle = HEX.ink;
    ctx.font = `bold 48px "${family}", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('VICTUS SECURITY', 104, 128);

    ctx.fillStyle = HEX.muted;
    ctx.font = `600 20px "${family}", sans-serif`;
    ctx.fillText('CLOUD PROTECTION', 106, 164);
  } else {
    // No usable font: keep a confident composition without text.
    roundRect(ctx, 104, 96, 320, 16, 8);
    ctx.fillStyle = HEX.ink;
    ctx.fill();
    roundRect(ctx, 104, 132, 200, 12, 6);
    ctx.fillStyle = HEX.muted;
    ctx.fill();
  }

  // Server rack motif on the right.
  const rackWidth = 150;
  const rackHeight = 34;
  const gap = 12;
  const stackHeight = rackHeight * 3 + gap * 2;
  const rackX = BANNER_WIDTH - 72 - 60 - rackWidth;
  const rackY = (BANNER_HEIGHT - stackHeight) / 2;
  for (let i = 0; i < 3; i += 1) {
    drawRack(ctx, rackX, rackY + i * (rackHeight + gap), rackWidth, rackHeight, accent);
  }

  return canvas.toBuffer('image/png');
}

function drawBadgeCanvas(variant) {
  const lib = getCanvas();
  if (!lib) return null;
  const accent = accentFor(variant);

  const canvas = lib.createCanvas(BADGE_SIZE, BADGE_SIZE);
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, BADGE_SIZE, BADGE_SIZE);
  bg.addColorStop(0, accent);
  bg.addColorStop(1, HEX.ink);
  roundRect(ctx, 0, 0, BADGE_SIZE, BADGE_SIZE, 56);
  ctx.fillStyle = bg;
  ctx.fill();

  // Soft highlight.
  ctx.save();
  roundRect(ctx, 0, 0, BADGE_SIZE, BADGE_SIZE, 56);
  ctx.clip();
  ctx.globalAlpha = 0.14;
  ctx.fillStyle = HEX.white;
  ctx.beginPath();
  ctx.arc(72, 60, 120, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Centered server-rack glyph.
  const rackWidth = 132;
  const rackHeight = 30;
  const gap = 14;
  const stackHeight = rackHeight * 3 + gap * 2;
  const rackX = (BADGE_SIZE - rackWidth) / 2;
  const rackY = (BADGE_SIZE - stackHeight) / 2;
  for (let i = 0; i < 3; i += 1) {
    const y = rackY + i * (rackHeight + gap);
    roundRect(ctx, rackX, y, rackWidth, rackHeight, 7);
    ctx.fillStyle = HEX.white;
    ctx.fill();
    roundRect(ctx, rackX + rackWidth - 26, y + rackHeight / 2 - 4, 8, 8, 4);
    ctx.fillStyle = i === 1 ? HEX.yellow : accent;
    ctx.fill();
  }

  return canvas.toBuffer('image/png');
}

/** @returns {{ buffer: Buffer, name: string } | null} */
function renderBanner(variant = 'brand') {
  return render('banner', variant, drawBannerCanvas);
}

/** @returns {{ buffer: Buffer, name: string } | null} */
function renderBadge(variant = 'brand') {
  return render('badge', variant, drawBadgeCanvas);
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
