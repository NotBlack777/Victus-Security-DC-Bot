'use strict';

/**
 * Victus Cloud palette and status accents.
 *
 * Public tokens follow the Victus Cloud UI guidelines: white, pale lavender,
 * near-black ink, brand purple, warm yellow, a soft border and muted text.
 * The status accents reuse the existing semantic colors so the bot keeps its
 * success / danger / warning / info language.
 */

const PALETTE = {
  white: 0xffffff,
  lavender: 0xf5f1ff,
  ink: 0x17131f,
  purple: 0x5b2acb,
  yellow: 0xf4c84b,
  line: 0xe8e1f2,
  muted: 0x68616f,
};

/** Container accent colors (numbers, for ContainerBuilder#setAccentColor). */
const COLORS = {
  brand: PALETTE.purple,
  trap: 0x4a1d96,
  success: 0x16a34a,
  danger: 0xb91c1c,
  warning: 0xb45309,
  info: 0x1d4ed8,
  neutral: PALETTE.muted,
};

/** The same palette as CSS hex strings, for the canvas renderer. */
const HEX = {
  brand: '#5B2ACB',
  trap: '#4A1D96',
  success: '#16A34A',
  danger: '#B91C1C',
  warning: '#B45309',
  info: '#1D4ED8',
  neutral: '#68616F',
  white: '#FFFFFF',
  lavender: '#F5F1FF',
  ink: '#17131F',
  yellow: '#F4C84B',
  line: '#E8E1F2',
  muted: '#68616F',
};

module.exports = { PALETTE, COLORS, HEX };
