import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAGED_MAX_TOTAL_BYTES, TranscriptStaging, findTranscript, forkInto, safeProjectKey, sessionIdOf, transcriptEntries,
} from '../src/fork/transcript.js';
import { makeTmpDir } from './tmp.js';

// Spec 2026-11-29-fork-and-handoff-design § On another device: the SDK's own
// fork over an in-memory store, against the SDK this server ships with.
const SOURCE = '11111111-1111-4111-8111-111111111111';

function transcript(): string {
  const user = { type: 'user', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', parentUuid: null, sessionId: SOURCE, cwd: '/old', timestamp: '2026-11-29T10:00:00.000Z', message: { role: 'user', content: 'hello' } };
  const assistant = { type: 'assistant', uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', parentUuid: user.uuid, sessionId: SOURCE, cwd: '/old', timestamp: '2026-11-29T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } };
  return `${JSON.stringify(user)}\n${JSON.stringify(assistant)}\n{"torn`;
}

describe('transcriptEntries', () => {
  it('skips a torn last line and anything that is not an object', () => {
    expect(transcriptEntries(Buffer.from('{"a":1}\n[1]\n\n"x"\n{"b":2}\n{"torn'))).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe('forkInto', () => {
  it('writes the fork under a new id, with fresh uuids and the new cwd, in the project directory of that cwd', async () => {
    const projects = makeTmpDir('projects');
    const cwd = makeTmpDir('cwd');
    const entries = transcriptEntries(Buffer.from(transcript()));
    expect(entries).toHaveLength(2);
    expect(sessionIdOf(entries)).toBe(SOURCE);
    const { sessionId: id, path } = await forkInto(entries, SOURCE, cwd, projects);
    expect(id).not.toBe(SOURCE);
    const [dir] = readdirSync(projects);
    expect(readdirSync(join(projects, dir))).toEqual([`${id}.jsonl`]);
    expect(path).toBe(join(projects, dir, `${id}.jsonl`));
    const lines = readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const messages = lines.filter((l) => l.type === 'user' || l.type === 'assistant');
    expect(messages.map((l) => l.sessionId)).toEqual([id, id]);
    expect(messages.map((l) => l.cwd)).toEqual([cwd, cwd]);
    expect(messages.map((l) => l.uuid)).not.toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(messages[1].parentUuid).toBe(messages[0].uuid);
    expect(findTranscript(projects, id)).toBe(path);
    expect(findTranscript(projects, SOURCE)).toBeNull();
  });

  it('refuses a project directory that is not one plain segment', async () => {
    for (const key of ['.', '..', 'a/b', '']) expect(safeProjectKey(key)).toBe(false);
    expect(safeProjectKey('-Users-me-repo')).toBe(true);
    const projects = makeTmpDir('projects');
    const fake = (async (_id: string, opts: any) => {
      await opts.sessionStore.append({ projectKey: '..', sessionId: 'n' }, [{ type: 'user' }]);
      return { sessionId: 'n' };
    }) as any;
    await expect(forkInto([{ sessionId: SOURCE }], SOURCE, '/x', projects, fake)).rejects.toThrow(/unexpected project directory/);
    expect(readdirSync(projects)).toEqual([]);
  });
});

describe('TranscriptStaging', () => {
  it('gives a staged transcript back once, by its ref, and drops one left too long', () => {
    const dir = makeTmpDir('staging');
    let now = Date.now();
    const staging = new TranscriptStaging(dir, () => now);
    const { ref } = staging.stage(Buffer.from('x'))!;
    expect(staging.take('../etc/passwd')).toBeNull();
    expect(staging.take(ref)?.toString()).toBe('x');
    expect(staging.take(ref)).toBeNull();
    const old = staging.stage(Buffer.from('y'))!.ref;
    utimesSync(join(dir, old), new Date(0), new Date(0));
    now = Date.now();
    staging.stage(Buffer.from('z'));
    expect(staging.take(old)).toBeNull();
  });

  it('stages the same bytes twice under two refs, and refuses what would pass the total', () => {
    const staging = new TranscriptStaging(makeTmpDir('staging'));
    const a = staging.stage(Buffer.from('same'))!.ref;
    const b = staging.stage(Buffer.from('same'))!.ref;
    expect(a).not.toBe(b);
    expect(staging.take(a)?.toString()).toBe('same');
    expect(staging.take(b)?.toString()).toBe('same');
    expect(staging.fits(STAGED_MAX_TOTAL_BYTES)).toBe(true);
    staging.stage(Buffer.from('more'));
    expect(staging.fits(STAGED_MAX_TOTAL_BYTES)).toBe(false);
  });
});
