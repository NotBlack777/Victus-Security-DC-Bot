'use strict';

/**
 * Victus Guard design tokens.
 *
 * The interface is deliberately monochrome: paper, ink, a hairline and muted
 * text. Containers carry no accent colour, so hierarchy comes from typography,
 * spacing and separators. The canvas renderer uses the same tokens.
 */

const PALETTE = {
  paper: 0xf7f6f3,
  ink: 0x141318,
  muted: 0x6b6a73,
  line: 0xe3e1dd,
  white: 0xffffff,
};

/** The same tokens as CSS hex strings, for the canvas renderer. */
const HEX = {
  paper: '#F7F6F3',
  ink: '#141318',
  muted: '#6B6A73',
  line: '#E3E1DD',
  white: '#FFFFFF',
};

module.exports = { PALETTE, HEX };
