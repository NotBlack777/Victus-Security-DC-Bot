'use strict';

/**
 * Canvas information cards.
 *
 * A card is one PNG with the same shape as a music player card: a square mark
 * on the left, a small uppercase eyebrow, a large title, a muted subtitle, a
 * list of label/value rows and a row of pills at the bottom.
 *
 * The text uses the bundled Inter font in `assets/fonts`, so the card looks the
 * same on every host, even a host with no system fonts. When canvas or the font
 * cannot load, `renderCard` returns null and the caller keeps its text panel.
 *
 * Cards are cached by their content, so an unchanged panel renders only once.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { HEX } = require('./theme');
const { drawStateGlyph } = require('./banner');

const WIDTH = 1000;
const PAD = 48;
const TILE = 172;
const TILE_RADIUS = 32;
const COLUMN_GAP = 36;
const RIGHT_X = PAD + TILE + COLUMN_GAP;
const RIGHT_WIDTH = WIDTH - RIGHT_X - PAD;
const LABEL_WIDTH = 292;
const VALUE_X = PAD + LABEL_WIDTH;
const VALUE_WIDTH = WIDTH - VALUE_X - PAD;
const MAX_CACHE = 96;

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONT_FILES = [
  ['Inter-Regular.ttf', 'VictusSans'],
  ['Inter-SemiBold.ttf', 'VictusSansSemi'],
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

/**
 * Register the bundled font. The two weights go under two family names because
 * a single family keeps only one face. A host without the files falls back to
 * its first system family, and a host with no font at all gets no cards.
 */
function getFonts() {
  if (fonts) return fonts;
  const canvasLib = getCanvas();
  if (!canvasLib) return null;

  let regular = null;
  let semi = null;
  for (const [file, alias] of FONT_FILES) {
    try {
      canvasLib.GlobalFonts.registerFromPath(path.join(FONT_DIR, file), alias);
      if (canvasLib.GlobalFonts.has(alias)) {
        if (alias === 'VictusSans') regular = alias;
        else semi = alias;
      }
    } catch (err) {
      console.warn(`[card] Could not load ${file} (${err.message}).`);
    }
  }

  if (!regular) {
    const family = canvasLib.GlobalFonts.families?.[0]?.family ?? null;
    if (!family) {
      console.warn('[card] No font available, card rendering disabled.');
      return null;
    }
    regular = family;
  }

  fonts = { regular, semi: semi ?? regular, semiWeight: semi ? '' : '600 ' };
  return fonts;
}

const fontsFor = (size, weight) => {
  const set = getFonts();
  if (!set) return null;
  if (weight === 'semi') return `${set.semiWeight}${size}px ${set.semi}`;
  return `${size}px ${set.regular}`;
};

/* -------------------------------------------------------------------------- */
/* Text helpers                                                                */
/* -------------------------------------------------------------------------- */

/** Cut a line until it fits, then add an ellipsis. */
function fit(ctx, value, maxWidth) {
  const text = String(value ?? '');
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}...`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.replace(/\s+$/, '')}...`;
}

/**
 * Wrap text into lines that fit `maxWidth`. Newlines start a new paragraph.
 * @returns {string[]} at most `maxLines` lines
 */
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
  // Mark a cut with an ellipsis on the last kept line.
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

/* -------------------------------------------------------------------------- */
/* Layout                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Measure the card and return its parts. Both the measure pass and the draw
 * pass use this, so the height always matches the content.
 */
function layout(ctx, spec) {
  const set = getFonts();
  const plan = { header: [], rows: [], pills: [], heights: {} };
  if (!set) return null;

  let y = PAD;

  // Right column: eyebrow, title, subtitle.
  const textLines = [];
  if (spec.eyebrow) {
    ctx.font = fontsFor(18, 'semi');
    textLines.push({ kind: 'eyebrow', lines: [fit(ctx, String(spec.eyebrow).toUpperCase(), RIGHT_WIDTH)] });
  }
  if (spec.title) {
    ctx.font = fontsFor(44, 'semi');
    textLines.push({ kind: 'title', lines: wrap(ctx, spec.title, RIGHT_WIDTH, 2) });
  }
  if (spec.subtitle) {
    ctx.font = fontsFor(23, 'regular');
    textLines.push({ kind: 'subtitle', lines: wrap(ctx, spec.subtitle, RIGHT_WIDTH, 3) });
  }

  const lineHeights = { eyebrow: 26, title: 52, subtitle: 31 };
  const gaps = { eyebrow: 12, title: 6, subtitle: 0 };

  let rightY = y + 6;
  for (const block of textLines) {
    block.y = rightY;
    block.lineHeight = lineHeights[block.kind];
    rightY += block.lines.length * block.lineHeight + gaps[block.kind];
  }

  const rightHeight = rightY - y;
  plan.heights.header = Math.max(TILE, rightHeight);
  plan.header = textLines;
  y += plan.heights.header + 34;

  plan.dividerY = y;
  y += 30;

  // Rows.
  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  for (const row of rows) {
    if (!row || !row.label) continue;
    if (!spec.compact) {
      ctx.font = fontsFor(19, 'regular');
      const labelLines = wrap(ctx, row.label, LABEL_WIDTH, 2);
      ctx.font = fontsFor(21, 'semi');
      const valueLines = wrap(ctx, row.value ?? '', VALUE_WIDTH, 3);
      const height = Math.max(labelLines.length * 26, valueLines.length * 29);
      plan.rows.push({ label: labelLines, value: valueLines, y, height });
      y += height + 20;
    } else {
      ctx.font = fontsFor(21, 'semi');
      const valueLines = wrap(ctx, row.value ?? '', RIGHT_WIDTH, 3);
      const height = Math.max(26, valueLines.length * 29);
      plan.rows.push({ value: valueLines, y, height });
      y += height + 20;
    }
  }

  // Pills.
  const pills = (Array.isArray(spec.pills) ? spec.pills : []).filter(Boolean).map(String);
  if (pills.length > 0) {
    y += 12;
    plan.pillsY = y;
    ctx.font = fontsFor(21, 'regular');
    const pillHeight = 54;
    const gap = 14;
    const maxX = WIDTH - PAD;
    let x = PAD;
    let rowY = y;

    for (const label of pills) {
      const pillWidth = Math.min(
        WIDTH - PAD * 2,
        ctx.measureText(label).width + 46,
      );
      if (x + pillWidth > maxX && x > PAD) {
        x = PAD;
        rowY += pillHeight + gap;
      }
      plan.pills.push({ label: fit(ctx, label, pillWidth - 46), x, y: rowY, width: pillWidth, height: pillHeight });
      x += pillWidth + gap;
    }
    y = rowY + pillHeight + 12;
  }

  plan.width = WIDTH;
  plan.height = Math.max(300, Math.round(y + PAD));
  return plan;
}

function drawCard(canvasLib, spec) {
  const probe = canvasLib.createCanvas(16, 16).getContext('2d');
  const plan = layout(probe, spec);
  if (!plan) return null;

  const canvas = canvasLib.createCanvas(plan.width, plan.height);
  const ctx = canvas.getContext('2d');

  // Paper card with rounded corners on a transparent background.
  roundRect(ctx, 0, 0, plan.width, plan.height, 30);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = HEX.paper;
  ctx.fillRect(0, 0, plan.width, plan.height);
  ctx.restore();

  // Hairline frame.
  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = 2;
  roundRect(ctx, 1, 1, plan.width - 2, plan.height - 2, 30);
  ctx.stroke();

  // The mark: an ink tile with a white glyph.
  roundRect(ctx, PAD, PAD, TILE, TILE, TILE_RADIUS);
  ctx.fillStyle = HEX.ink;
  ctx.fill();
  ctx.save();
  ctx.translate(PAD + TILE / 2 - 128, PAD + TILE / 2 - 128);
  drawStateGlyph(ctx, spec.mark ?? 'brand', TILE * 0.58);
  ctx.restore();

  // Header text.
  ctx.textBaseline = 'top';
  for (const block of plan.header) {
    if (block.kind === 'eyebrow') {
      ctx.fillStyle = HEX.muted;
      ctx.font = fontsFor(18, 'semi');
    } else if (block.kind === 'title') {
      ctx.fillStyle = HEX.ink;
      ctx.font = fontsFor(44, 'semi');
    } else {
      ctx.fillStyle = HEX.muted;
      ctx.font = fontsFor(23, 'regular');
    }
    block.lines.forEach((line, index) => {
      ctx.fillText(line, RIGHT_X, block.y + index * block.lineHeight);
    });
  }

  // Hairline under the header.
  ctx.strokeStyle = HEX.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, plan.dividerY);
  ctx.lineTo(plan.width - PAD, plan.dividerY);
  ctx.stroke();

  // Rows.
  for (const row of plan.rows) {
    if (!spec.compact && row.label) {
      ctx.fillStyle = HEX.muted;
      ctx.font = fontsFor(19, 'regular');
      row.label.forEach((line, index) => ctx.fillText(line, PAD, row.y + index * 26));
      ctx.fillStyle = HEX.ink;
      ctx.font = fontsFor(21, 'semi');
      row.value.forEach((line, index) => ctx.fillText(line, VALUE_X, row.y + index * 29));
    } else {
      ctx.fillStyle = HEX.ink;
      ctx.font = fontsFor(21, 'semi');
      row.value.forEach((line, index) => ctx.fillText(line, PAD, row.y + index * 29));
    }
  }

  // Pills: outlined, no fill, so the card stays quiet.
  ctx.font = fontsFor(21, 'regular');
  for (const pill of plan.pills) {
    roundRect(ctx, pill.x, pill.y, pill.width, pill.height, pill.height / 2);
    ctx.strokeStyle = HEX.line;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = HEX.ink;
    ctx.fillText(pill.label, pill.x + 23, pill.y + 15);
  }

  return canvas.toBuffer('image/png');
}

const cache = new Map();

/**
 * Render one card.
 * @param {object} spec
 * @param {string} [spec.eyebrow] small uppercase line above the title
 * @param {string} [spec.title] large heading
 * @param {string} [spec.subtitle] muted line under the title
 * @param {Array<{label: string, value: string}>} [spec.rows] label/value rows
 * @param {string[]} [spec.pills] outlined pills under the rows
 * @param {boolean} [spec.compact] draw rows as single values without labels
 * @param {string} [spec.mark] state glyph for the tile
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
