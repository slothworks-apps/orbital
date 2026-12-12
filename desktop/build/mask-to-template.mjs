/**
 * Turns an opaque black-on-white render into a macOS template image: pure
 * black pixels whose alpha carries the ink, which is the only channel the menu
 * bar reads (spec: 2026-09-22-desktop-background-mode-design).
 *
 * It exists because qlmanage — the SVG renderer make-icon.sh already uses, and
 * the only one on a stock macOS — flattens transparency onto white. A
 * black-on-white render is that same shape with the alpha written into the
 * colour channels instead, so recovering it is one subtraction per pixel.
 *
 * Usage: node mask-to-template.mjs <in.png> <out.png>
 */

import { writeFileSync } from 'node:fs';
import { CHANNELS, OPAQUE, decode, encode } from './png.mjs';

// The optional third argument, `#rrggbb`, inks the glyph in that colour
// instead of black: the coloured tray icon Windows and Linux get, where no
// system restyles a template image (make-platform-icons.sh).
const [input, output, colour = '#000000'] = process.argv.slice(2);
if (!input || !output || !/^#[0-9a-f]{6}$/i.test(colour)) {
  console.error('usage: node mask-to-template.mjs <in.png> <out.png> [#rrggbb]');
  process.exit(1);
}
const ink = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));

const image = decode(input);
for (let i = 0; i < image.pixels.length; i += CHANNELS) {
  // The render is greyscale, so any channel is the luminance; white is paper
  // and black is ink, which is the alpha the menu bar wants.
  const alpha = OPAQUE - image.pixels[i];
  image.pixels[i] = ink[0];
  image.pixels[i + 1] = ink[1];
  image.pixels[i + 2] = ink[2];
  image.pixels[i + 3] = alpha;
}
writeFileSync(output, encode(image));
console.log(`wrote ${output}`);
