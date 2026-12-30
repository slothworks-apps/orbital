import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueryFn } from '../src/runner/runner.js';
import { Cleaner, NO_IDENTITY, REPLAY_TMP, findPrivate, type Identity } from './recordings/clean.js';
import { fakeClock } from './recordings/clock.js';
import { OutputLog } from './recordings/output.js';
import { recordingProfile } from './recordings/profile.js';
import { shownOptions, type Entry, type FromOrbital, type FromSdk } from './recordings/recording.js';
import { Recorder } from './recordings/recorder.js';
import { replay } from './recordings/replay.js';
import { play, type Scenario } from './recordings/stage.js';
import { makeTmpDir } from './tmp.js';

afterEach(() => {
  vi.useRealTimers();
});

const SESSION = '00000000-0000-4000-8000-000000000001';

function entries(...bodies: Array<FromSdk | FromOrbital>): Entry[] {
  return bodies.map((body, i) => ({ n: i + 1, t: i * 10, ...body }));
}
const start: FromOrbital = { kind: 'start', sessionId: SESSION, options: {} };
const sent = (text: string): FromOrbital => ({
  kind: 'sent',
  message: { type: 'user', session_id: SESSION, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text }] } },
});
const ask: FromSdk = { kind: 'callback', id: 1, callback: 'canUseTool', args: ['Bash', { command: 'ls' }, { toolUseID: 'toolu_1' }] };

/** What a replay says when it fails. */
async function failureOf(run: Scenario['run'], file: Entry[]): Promise<string> {
  try {
    await replay({ name: 'made-up', run }, [file], fakeClock(), makeTmpDir('replay'));
  } catch (err) {
    return (err as Error).message;
  }
  return 'it passed';
}

describe('a replay that does not go as recorded', () => {
  it('names what Orbital never did', async () => {
    const message = await failureOf(async (stage) => {
      const session = await stage.start('hi');
      await session.until(session.turnEnd());
    }, entries(start, sent('hi'), ask, { kind: 'reply', id: 1, result: { behavior: 'allow' } }));
    expect(message).toContain('Orbital never did what the recording has next: the answer to canUseTool Bash');
    expect(message).toContain('1.jsonl:4');
  });

  it('names what the scenario waits for when nothing can move', async () => {
    const message = await failureOf(async (stage) => {
      const session = await stage.start('hi');
      await session.until(session.decision());
    }, entries(start, sent('hi'), sent('more')));
    expect(message).toContain('the message {"role":"user","content":[{"type":"text","text":"more"}]}');
    expect(message).toContain('the scenario waits for a decision to be shown to the user');
  });

  it('names both sides when Orbital does something else', async () => {
    const message = await failureOf(async (stage) => {
      await stage.start('hello');
    }, entries(start, sent('hi')));
    expect(message).toMatch(/recorded: the message .*"hi".*\n\s*now: the message .*"hello"/);
  });

  it('holds the verdict of an answer against the recorded one', async () => {
    const message = await failureOf(async (stage) => {
      const session = await stage.start('hi');
      await session.until(session.decision());
      await session.deny();
    }, entries(start, sent('hi'), ask, { kind: 'reply', id: 1, result: { behavior: 'allow' } }));
    expect(message).toMatch(/recorded: the answer to canUseTool Bash, {"behavior":"allow"}\n\s*now: .*"behavior":"deny"/);
  });

  it('names what Orbital did past the end', async () => {
    const message = await failureOf(async (stage) => {
      const session = await stage.start('hi');
      await session.until(session.turnEnd());
    }, entries(start, sent('hi'), { kind: 'message', message: { type: 'result', session_id: SESSION } }));
    expect(message).toContain('The recording is over, and Orbital did more: the control call getContextUsage');
  });

  it('fails a scenario that goes on after the recording', async () => {
    const message = await failureOf(async (stage) => {
      const session = await stage.start('hi');
      await session.until(session.turnEnd());
    }, entries(start, sent('hi')));
    expect(message).toContain('The recording is over, and the scenario is not');
    expect(message).toContain('the scenario waits for the turn to end');
  });

  it('names a hook Orbital no longer has', async () => {
    const message = await failureOf(async (stage) => {
      await stage.start('hi');
    }, entries(start, sent('hi'), { kind: 'callback', id: 1, callback: { event: 'Stop', matcher: 0, hook: 0 }, args: [{}, null, {}] }));
    expect(message).toContain('The recording calls Stop hook 0.0, which Orbital no longer gives the SDK');
  });
});

/**
 * A small stand-in for the CLI: it answers every message, asks before a tool
 * when the message says "tool", and answers "long" only once interrupted.
 */
function fakeCli(): QueryFn {
  return ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
    const session_id = options.sessionId ?? options.resume;
    let interrupted = () => {};
    async function* gen() {
      yield { type: 'system', subtype: 'init', session_id, uuid: randomUUID(), model: 'm', tools: ['Bash'] };
      for await (const msg of prompt) {
        const text = msg.message.content[0].text as string;
        if (text.includes('tool')) {
          await options.hooks.PreToolUse[0].hooks[0](
            { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }, 'toolu_1', { signal: new AbortController().signal },
          );
          const verdict = await options.canUseTool('Bash', { command: 'x' }, { toolUseID: 'toolu_1', signal: new AbortController().signal });
          yield {
            type: 'user', session_id, uuid: randomUUID(), parent_tool_use_id: null,
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: verdict.behavior }] },
          };
        }
        if (text.includes('long')) await new Promise<void>((resolve) => { interrupted = resolve; });
        yield {
          type: 'assistant', session_id, uuid: randomUUID(), parent_tool_use_id: null, user_message_uuid: msg.uuid,
          message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: `re: ${text}` }] },
        };
        yield { type: 'result', subtype: 'success', session_id, uuid: randomUUID(), usage: {} };
      }
    }
    return Object.assign(gen(), {
      interrupt: () => Promise.resolve(interrupted()),
      setPermissionMode: () => Promise.resolve(),
      getContextUsage: () => Promise.resolve({ totalTokens: 7, memoryFiles: ['x'] }),
    });
  };
}

describe('a recording', () => {
  // Every step a scenario has. The recorder can otherwise only be tried on a
  // real session, where a mistake in it costs a recording.
  const everyStep: Scenario = {
    name: 'every-step',
    async run(stage) {
      const session = await stage.start('one');
      await session.until(session.turnEnd());
      await session.setPermissionMode('plan');
      await session.send('tool');
      await session.allowUntil(session.turnEnd());
      await session.send('long');
      await session.interrupt();
      await session.until(session.turnEnd());
      await session.stop();
      await session.resume('back');
      await session.until(session.turnEnd());
      await session.send('dropped');
      await session.until(session.says('dropped'));
      await session.until(session.turnEnd());
      const fork = await session.fork('beside');
      await fork.until(fork.turnEnd());
      await session.rewind('instead');
      await session.until(session.turnEnd());
    },
  };

  /** What came out, in order, without the ids and times that differ by run. Answers to the SDK are in the files. */
  const shape = (outputs: any[]) =>
    outputs.filter((o) => !o.reply).map((o) => o.callback ?? (o.start ? 'start' : `${o.payload.event} ${o.payload.status ?? o.payload.message?.text ?? ''}`));

  it('replays as it was recorded, cleaned', async () => {
    const log = new OutputLog();
    const recorder = new Recorder(fakeCli(), log, 5_000);
    const configDir = makeTmpDir('recorder');
    await play(everyStep, recorder, log, { cwd: '/work/project', configDir, env: {} });
    expect(recorder.files).toHaveLength(4);

    const cleaned = new Cleaner(NO_IDENTITY).clean(recorder.files);
    expect(findPrivate(cleaned)).toEqual([]);
    const { text, options } = await replay(everyStep, cleaned, fakeClock(), configDir);
    expect(shape(JSON.parse(text))).toEqual(shape(log.entries));
    // The rewind names the entries of the recording, not this run's random ones.
    expect(options[3]).toMatchObject({ resume: options[1].resume, resumeSessionAt: expect.any(String) });
    expect(text).not.toMatch(/<id \d+>/);

    // The same files give the same text, or no expected file could be stored.
    vi.useRealTimers();
    expect((await replay(everyStep, cleaned, fakeClock(), configDir)).text).toBe(text);
  });

  it('turns a wait for something that never comes into an error', async () => {
    const recorder = new Recorder(fakeCli(), new OutputLog(), 10);
    await expect(recorder.until({ what: 'the moon', find: () => undefined })).rejects.toThrow('gave up waiting for the moon');
  });

  it('keeps only the start options on the list', () => {
    const shown = shownOptions({
      cwd: '/p', env: { TOKEN: 'x' }, systemPrompt: 'x', brandNew: 'x',
      hooks: { Stop: [{ hooks: [] }] }, mcpServers: { orbital: { secret: 'x' } },
    });
    expect(shown).toEqual({ cwd: '/p', hooks: ['Stop:*'], mcpServers: ['orbital'] });
  });
});

describe('cleaning a recording', () => {
  const identity: Identity = {
    paths: [
      { path: '/Users/jdoe', as: '/work/home' },
      { path: '/Users/jdoe/x/project', as: '/work/project' },
    ],
    words: [{ value: 'jdoe', as: 'someone' }, { value: 'Jane Doe', as: 'removed' }, { value: 'janes-mac', as: 'host' }],
  };
  const message = (m: Record<string, any>): FromSdk => ({ kind: 'message', message: m });
  const clean = (...bodies: FromSdk[]) => new Cleaner(identity).clean([entries(...bodies)])[0].map((e) => (e as { message: any }).message);
  // Put together here, so that no scanner takes them for real ones.
  const secrets = [`sk-ant-${'a1'.repeat(12)}`, `ghp_${'b2'.repeat(12)}`, `Bearer ${'c3'.repeat(12)}`, `eyJ${'d4'.repeat(8)}.${'e5'.repeat(8)}`];

  it.each([
    ['the project folder', 'in /Users/jdoe/x/project/a.txt', 'in /work/project/a.txt'],
    ['a folder as the CLI names it', '/c/-Users-jdoe-x-project/1', '/c/-work-project/1'],
    ['the home folder', '/Users/jdoe/.zshrc', '/work/home/.zshrc'],
    ['somebody else\'s home folder', 'ls /home/max/y', 'ls /work/home/y'],
    ['a temporary folder', '/private/tmp/claude-501/t/b1.output', '/work/scratch/t/b1.output'],
    ['the per-user temporary folder', '/var/folders/ab/c_d/T/x', '/work/scratch/x'],
    ['a name in any case', 'Hello JANE DOE', 'Hello removed'],
    ['a short name as a whole word only', 'jdoe, jdoes', 'someone, jdoes'],
    ['a host name', 'janes-mac.local and other.local', 'host and host'],
    ['an email address', 'to a.b@example.co.uk now', 'to removed-email now'],
    ...secrets.map((secret) => ['a secret', `key ${secret} end`, 'key removed-secret end']),
  ])('replaces %s', (_what, before, after) => {
    const cleaner = new Cleaner(identity);
    expect(cleaner.text(before)).toBe(after);
    expect(cleaner.text(after)).toBe(after);
  });

  const named: Identity = {
    paths: [{ path: '/tmp', as: REPLAY_TMP }],
    words: ['Zoëlle Strønd', 'zoelle.s+rec@example.com', 'Ann Organization'].map((value) => ({ value, as: 'removed' })),
  };
  it.each([
    ['one part of a name', 'ask Zoëlle now', 'ask removed now'],
    ['a name without its accents, over a line end', 'by ZOELLE\n  Strond.', 'by removed.'],
    ['a name whose accents are characters of their own', 'by Zoe\u0308lle', 'by removed'],
    ['the name in an address', 'cd zoelle.s', 'cd removed'],
    ['a temporary folder that is known', 'cd /tmp/a', 'cd /work/scratch/a'],
  ])('replaces and finds %s', (_what, before, after) => {
    const cleaner = new Cleaner(named);
    const found = (text: string) => findPrivate([entries(message({ text }))], named);
    expect(found(before)).toHaveLength(1);
    expect(cleaner.text(before)).toBe(after);
    expect(cleaner.text(after)).toBe(after);
    expect(found(after)).toEqual([]);
  });

  it('leaves alone a part of a name that is an ordinary word', () => {
    const text = 'an annotation of the organization, ann said';
    expect(new Cleaner(named).text(text)).toBe(text);
    expect(new Cleaner(named).text('of Ann Organization')).toBe('of removed');
  });

  it('drops a private field whatever is in it, and reports one that is left', () => {
    const raw = message({ account: { plan: 'max' }, user_id: 7, org_name: ['x'], output_tokens: 3 });
    expect(clean(raw)).toEqual([{ output_tokens: 3 }]);
    expect(findPrivate([entries(raw)])).toEqual(['account', 'user_id', 'org_name'].map((key) =>
      `1.jsonl:1 message.message.${key}: a field that names an account or a secret`));
  });

  it('leaves ordinary text alone', () => {
    const text = 'Edit settings.local.json in ~/.local/bin; user_temporary, output_tokens, msg_1, a1b2c3';
    expect(new Cleaner(identity).text(text)).toBe(text);
  });

  it('gives an id the same replacement everywhere, in every file', () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const files = [entries(message({ uuid: a, of: `x/${b}.jsonl` })), entries(message({ uuid: b, id: 'msg_01ABCDEFGHIJKLMN' }))];
    const [[one], [two]] = new Cleaner(identity).clean(files) as any;
    expect(one.message.of).toBe(`x/${two.message.uuid}.jsonl`);
    expect(one.message.uuid).not.toBe(two.message.uuid);
    expect(two.message.id).toBe('msg_1');
  });

  it('finds a path cut in two by the stream, and keeps the pieces adding up to the block', () => {
    const delta = (text: string) => message({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
    const whole = 'see /Users/jdoe/x/project/a.txt';
    const out = clean(delta('see /Use'), delta('rs/jd'), delta('oe/x/project/a.txt'), message({ text: whole }));
    expect(out.slice(0, 3).map((m) => m.event.delta.text).join('')).toBe(out[3].text);
    expect(out[3].text).toBe('see /work/project/a.txt');
  });

  it('drops the lists of init, the account and what is encrypted', () => {
    const [init, frame, limit] = clean(
      message({ type: 'system', subtype: 'init', model: 'm', skills: ['mine'], mcp_servers: [{ name: 'my mail' }, { name: 'orbital' }] }),
      message({ type: 'assistant', accountUuid: 'x', message: { content: [{ type: 'thinking', thinking: 'hm', signature: 'abc' }] } }),
      message({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4 } }),
    );
    expect(init).toEqual({ type: 'system', subtype: 'init', model: 'm', mcp_servers: [{ name: 'orbital' }] });
    expect(frame).toEqual({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm', signature: '' }] } });
    expect(limit.rate_limit_info).toEqual({ status: 'allowed', rateLimitType: 'five_hour' });
  });

  it('names the field that still holds something private, and not what it holds', () => {
    const problems = findPrivate([entries(message({ a: { b: ['fine', `by Jane Doe, x@example.com`] } }))], identity);
    expect(problems).toEqual([
      '1.jsonl:1 message.message.a.b[1]: a known private value',
      '1.jsonl:1 message.message.a.b[1]: an email address',
    ]);
  });

  it('looks for private values across the pieces of a stream', () => {
    const delta = (text: string) => message({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { text } } });
    expect(findPrivate([entries(delta('x@exam'), delta('ple.com'))])).toEqual([
      '1.jsonl:1 the block streamed from here: an email address',
    ]);
  });
});

describe('the profile a recording is made under', () => {
  it('has to be given, and is never the one in everyday use', () => {
    const home = makeTmpDir('home');
    const own = join(home, '.claude');
    mkdirSync(join(own, 'inside'), { recursive: true });
    symlinkSync(own, join(home, 'link'));
    mkdirSync(join(home, 'recording'));
    writeFileSync(join(home, 'file'), '');
    expect(() => recordingProfile(undefined, home)).toThrow('--config-dir');
    for (const path of [own, '~/.claude', `${own}/`, join(own, 'inside'), join(home, 'link')]) {
      expect(() => recordingProfile(path, home), path).toThrow('everyday use');
    }
    expect(() => recordingProfile(join(home, 'nowhere'), home)).toThrow('does not exist');
    expect(() => recordingProfile(join(home, 'file'), home)).toThrow('does not exist');
    expect(recordingProfile(join(home, 'recording'), home)).toBe(join(home, 'recording'));
  });
});
