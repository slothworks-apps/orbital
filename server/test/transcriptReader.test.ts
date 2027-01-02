import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TranscriptReader } from '../src/transcript/reader.js';

const line = (uuid: string, parentUuid: string | null, content: unknown, more: object = {}) =>
  `${JSON.stringify({ type: 'user', uuid, parentUuid, message: { role: 'user', content }, ...more })}\n`;
const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };

describe('TranscriptReader', () => {
  let dir: string;
  let file: string;
  let stored: string[];
  let reader: TranscriptReader;
  const texts = () => reader.read(file).messages.map((m) => m.text);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orbital-reader-'));
    file = join(dir, 't.jsonl');
    stored = [];
    reader = new TranscriptReader(2, { put: (_type, data) => { stored.push(data); return { ref: `${data}.png`, w: 1, h: 1, bytes: 3 }; } });
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it('reads what was appended and nothing before it again', () => {
    writeFileSync(file, line('a', null, [picture]));
    expect(reader.read(file).messages[0].images).toEqual([{ ref: 'AAAA.png', w: 1, h: 1, bytes: 3 }]);
    appendFileSync(file, line('b', 'a', 'two'));
    const { messages } = reader.read(file);
    expect(messages.map((m) => m.text)).toEqual([undefined, 'two']);
    expect(messages[0].images).toHaveLength(1);
    expect(stored).toEqual(['AAAA']);
    reader.forget(file);
    reader.read(file);
    expect(stored).toEqual(['AAAA', 'AAAA']);
  });

  it('shows a line caught half written once it is whole, and a last one without its newline once', () => {
    const two = line('b', 'a', 'dvě ž');
    const half = Buffer.from(two).subarray(0, Buffer.byteLength(two) - 6);
    writeFileSync(file, line('a', null, 'one'));
    appendFileSync(file, half);
    expect(texts()).toEqual(['one']);
    appendFileSync(file, Buffer.from(two).subarray(half.length, -1));
    expect(texts()).toEqual(['one', 'dvě ž']);
    appendFileSync(file, `\n${line('c', 'b', 'three')}`);
    expect(texts()).toEqual(['one', 'dvě ž', 'three']);
  });

  it('starts over when the file was written anew or cut', () => {
    writeFileSync(file, line('a', null, 'one') + line('b', 'a', 'two'));
    expect(texts()).toEqual(['one', 'two']);
    writeFileSync(file, line('x', null, 'another') + line('y', 'x', 'conversation') + line('z', 'y', 'longer'));
    expect(texts()).toEqual(['another', 'conversation', 'longer']);
    writeFileSync(file, line('x', null, 'another'));
    expect(texts()).toEqual(['another']);
  });

  it('sees a rewind that was appended', () => {
    writeFileSync(file, line('a', null, 'one') + line('b', 'a', 'two') + line('c', 'b', 'dropped'));
    expect(texts()).toEqual(['one', 'two', 'dropped']);
    appendFileSync(file, line('d', 'b', 'instead'));
    expect(texts()).toEqual(['one', 'two', 'instead']);
  });

  it('keeps the answers of a result, and reads the same warmed as not', async () => {
    writeFileSync(file, line('a', null, [{ type: 'tool_result', tool_use_id: 't', content: [picture] }], { toolUseResult: { answers: { Q: 'A' }, file: 'x' } }));
    await Promise.all([reader.warm(file), reader.warm(file)]);
    expect(stored).toEqual(['AAAA']);
    expect(reader.read(file).messages[0]).toMatchObject({ role: 'tool_result', answers: { Q: 'A' }, images: [{ ref: 'AAAA.png' }] });
    await expect(reader.warm(join(dir, 'none'))).rejects.toThrow();
  });
});
