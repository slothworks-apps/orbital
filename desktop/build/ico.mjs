/**
 * Wraps PNG files into one Windows `.ico`. Every Windows since Vista reads
 * PNG-compressed entries, so each image goes in as it is — no BMP encoding,
 * and no npm dependency for it.
 *
 * Usage: node ico.mjs <out.ico> <in.png>...   (each PNG square, at most 256 px)
 */

import { readFileSync, writeFileSync } from 'node:fs';

const [output, ...inputs] = process.argv.slice(2);
if (!output || inputs.length === 0) {
  console.error('usage: node ico.mjs <out.ico> <in.png>...');
  process.exit(1);
}

const HEADER = 6;
const ENTRY = 16;
const images = inputs.map((file) => {
  const data = readFileSync(file);
  // IHDR is the first chunk: width and height at bytes 16 and 20.
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width !== height || width > 256) throw new Error(`${file} is ${width}x${height}; an icon entry is square, at most 256 px`);
  return { data, size: width };
});

const header = Buffer.alloc(HEADER + ENTRY * images.length);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach(({ data, size }, i) => {
  const at = HEADER + ENTRY * i;
  header.writeUInt8(size === 256 ? 0 : size, at); // 0 means 256
  header.writeUInt8(size === 256 ? 0 : size, at + 1);
  header.writeUInt8(0, at + 2); // no palette
  header.writeUInt8(0, at + 3);
  header.writeUInt16LE(1, at + 4); // planes
  header.writeUInt16LE(32, at + 6); // bits per pixel
  header.writeUInt32LE(data.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += data.length;
});
writeFileSync(output, Buffer.concat([header, ...images.map((image) => image.data)]));
console.log(`wrote ${output}`);
