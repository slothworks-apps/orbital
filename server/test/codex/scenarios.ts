import type { Asked, Part } from './model.js';
import type { Scenario } from './stage.js';

/** What the model does by a word in the user's last message. After a tool's result it says it is done. */
const by = (words: Record<string, (asked: Asked) => Part[]>) => (asked: Asked): Part[] => {
  if (asked.results.length > 0) return [{ say: 'That is done.' }];
  const word = Object.keys(words).find((w) => asked.user.includes(w));
  return word === undefined ? [{ say: `You said: ${asked.user}` }] : words[word](asked);
};

/** Outside the folder, so the workspace mode has to ask. Never there, whatever the answer. */
const askFor = (what: string): Part => ({
  call: 'exec_command',
  args: { cmd: `echo ${what}`, sandbox_permissions: 'require_escalated', justification: `May I run ${what}?` },
});

/** Codex asks about both at once, in either order, so they are the same but for their ids. */
const twice = [askFor('either'), askFor('either')];

const patch = (...lines: string[]): Part => ({ patch: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });

export const SCENARIOS: Scenario[] = [
  {
    name: 'answer-then-second-turn',
    model: by({
      think: () => [{ think: '**Looking**\nAt the question.\n\n**Answering**\nIt is easy.' }, { say: 'The answer is four.' }],
      model: ({ model, effort }) => [{ say: `This is ${model} at ${effort}.` }],
    }),
    async run(s) {
      await s.start('think: two and two?');
      await s.turnEnd();
      await s.setModel('gpt-6-sol', 'high');
      await s.send('Which model is this?');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'stop-and-resume',
    model: by({}),
    async run(s) {
      await s.start('first');
      await s.turnEnd();
      await s.stop();
      await s.history();
      await s.resume('second');
      await s.turnEnd();
      await s.send('third');
      await s.turnEnd();
      await s.history(2);
      await s.stop();
      await s.history(1);
    },
  },
  {
    name: 'commands',
    model: by({
      fails: () => [{ call: 'exec_command', args: { cmd: `echo "it's out"; exit 3` } }],
      reads: () => [{ call: 'exec_command', args: { cmd: 'cat notes.txt | head -1' } }],
      search: () => [{ search: 'orbits' }, { say: 'Found some.' }],
    }),
    files: { 'notes.txt': 'one\ntwo\n' },
    async run(s) {
      await s.start('a command that fails');
      await s.turnEnd();
      await s.send('a command that reads');
      await s.turnEnd();
      await s.send('search the web');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'file-changes',
    files: { 'a.txt': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n', 'gone.txt': 'bye\n', 'old.txt': 'x\ny\n', 'plain.txt': 'same\n' },
    model: by({
      several: () => [patch(
        '*** Update File: a.txt', '@@', ' one', '-two', '+TWO', ' three', '@@', ' six', '-seven', '+SEVEN',
        '*** Add File: new.txt', '+new', '+file', '*** Delete File: gone.txt',
        '*** Update File: old.txt', '*** Move to: moved.txt', '@@', ' x', '-y', '+z',
      )],
    }),
    async run(s) {
      await s.start('change several files');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'approvals',
    model: by({
      two: () => twice,
      once: () => [askFor('once')],
    }),
    async run(s) {
      // Codex asks both at once; the user is asked one after the other.
      await s.start('run two commands');
      await s.decision();
      // Codex does not offer the session here, so this has to come out as a plain yes.
      await s.answer({ approved: true, forSession: true });
      await s.decision();
      await s.answer({ approved: false, message: 'Not that one, look around first.' });
      await s.turnEnd();
      await s.send('run it once');
      await s.decision();
      await s.answer({ approved: false });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'read-only-changes',
    files: { 'a.txt': 'one\n', 'b.txt': 'one\n' },
    model: by({
      one: () => [patch('*** Update File: a.txt', '@@', '-one', '+two')],
      both: () => [patch('*** Update File: a.txt', '@@', '-two', '+three', '*** Update File: b.txt', '@@', '-one', '+two')],
      again: () => [patch('*** Update File: a.txt', '@@', '-two', '+four')],
    }),
    async run(s) {
      await s.start('change one', { mode: ':read-only' });
      await s.decision();
      await s.answer({ approved: true });
      await s.turnEnd();
      await s.send('change both');
      await s.decision();
      await s.answer({ approved: false });
      await s.turnEnd();
      await s.send('again');
      await s.decision();
      await s.answer({ approved: true, forSession: true });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'full-access',
    model: by({ run: () => [askFor('freely')] }),
    async run(s) {
      await s.start('run it', { mode: ':danger-full-access' });
      await s.turnEnd();
    },
  },
  {
    name: 'message-during-a-turn',
    model: by({ long: () => [{ say: 'First this. ' }, { sayForever: 'This will never ' }], stop: () => [{ say: 'Then I stop.' }] }),
    async run(s) {
      await s.start('a long answer');
      await s.streaming();
      await s.streaming();
      await s.send('stop with it');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'interrupts',
    model: by({
      long: () => [{ sayForever: 'This will never ' }],
      sleep: () => [{ call: 'exec_command', args: { cmd: 'sleep 30', yield_time_ms: 20000 } }],
      ask: () => twice,
    }),
    async run(s) {
      await s.start('a long answer');
      await s.streaming();
      await s.interrupt();
      await s.send('now sleep');
      await s.calls('exec_command');
      await s.interrupt();
      await s.send('now ask');
      await s.decision();
      await s.interrupt();
      await s.send('and on');
      await s.status('needs_input');
      await s.history();
    },
  },
  {
    name: 'orbital-tools',
    model: by({
      list: () => [{ call: 'list_sessions', args: {}, namespace: 'mcp__io_slothworks_orbital' }],
      archive: () => [{ call: 'archive_session', args: { sessionId: 'x' }, namespace: 'mcp__io_slothworks_orbital' }],
    }),
    async run(s) {
      await s.start('list the sessions');
      await s.turnEnd();
      await s.send('archive one');
      await s.decision();
      await s.answer({ approved: true });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'images',
    model: by({ see: ({ images }) => [{ say: `I see ${images}.` }] }),
    async run(s) {
      await s.start('see this', { attachments: ['picture.png'] });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'errors',
    model: by({
      bad: () => [{ refuse: 400, body: { error: { message: 'That is not a request.', type: 'invalid_request_error' } } }],
      limit: () => [{ refuse: 429, body: { error: { type: 'usage_limit_reached', message: 'limit', plan_type: 'plus' } } }],
    }),
    async run(s) {
      await s.start('a bad request');
      await s.turnEnd();
      await s.send('over the limit');
      await s.turnEnd();
      await s.send('fine again');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'death-during-a-turn',
    model: by({ long: () => [{ sayForever: 'This will never ' }] }),
    async run(s) {
      await s.start('a long answer');
      await s.streaming();
      await s.crash();
      await s.resume('are you there?');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'models-and-modes',
    model: by({}),
    run: (s) => s.offers(),
  },
];
