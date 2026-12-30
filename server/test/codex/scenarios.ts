import { resetAt, type Asked, type Part } from './model.js';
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

const spawn = (name: string, message: string): Part =>
  ({ call: 'spawn_agent', namespace: 'collaboration', args: { task_name: name, message, fork_turns: 'none' } });

const run = (cmd: string, yieldMs: number): Part => ({ call: 'exec_command', args: { cmd, yield_time_ms: yieldMs } });

/** Codex asks its model for the summary of a compaction in words of its own. */
const COMPACTING = /CONTEXT CHECKPOINT/;

/** How the request of Codex's own reviewer begins. */
const REVIEWING = /^The following is the Codex agent/;

const COLOUR = {
  id: 'colour', header: 'Colour', question: 'Which colour?',
  options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }],
};

const thePlan = '# The plan\n\n1. Look\n2. Write a file\n';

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
    name: 'outside-the-folder',
    files: { 'a.txt': 'one\n' },
    model: by({
      write: () => [patch('*** Add File: ../outside.txt', '+one', '+two', '*** Update File: a.txt', '@@', '-one', '+two')],
    }),
    async run(s) {
      await s.start('write outside');
      await s.decision();
      await s.answer({ approved: true });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'approve-for-me',
    model: (asked) => {
      if (REVIEWING.test(asked.user)) {
        return [{ say: JSON.stringify({ risk_level: 'low', user_authorization: 'high', outcome: asked.user.includes('echo fine') ? 'allow' : 'deny', rationale: 'It was asked for.' }) }];
      }
      return by({ fine: () => [askFor('fine')], bad: () => [askFor('bad')] })(asked);
    },
    async run(s) {
      await s.start('do what is fine', { mode: 'approve-for-me' });
      await s.turnEnd();
      await s.send('do what is bad');
      await s.turnEnd();
      await s.setMode(':workspace');
      await s.send('now ask me: fine');
      await s.decision();
      await s.answer({ approved: true });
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
    name: 'message-the-turn-ends-without',
    model: by({
      sleep: () => [{ call: 'exec_command', args: { cmd: 'sleep 30', yield_time_ms: 20000 } }],
      more: () => [{ say: 'Here is more.' }],
    }),
    async run(s) {
      await s.start('now sleep');
      await s.calls('exec_command');
      await s.send('say more');
      await s.interrupt();
      await s.status('working');
      await s.status('needs_input');
      await s.history();
    },
  },
  {
    name: 'interrupts',
    model: by({
      long: () => [{ sayForever: 'This will never ' }],
      sleep: () => [{ call: 'exec_command', args: { cmd: 'sleep 30', yield_time_ms: 20000 } }],
      // One: whether a second is asked before the interrupt comes is chance.
      ask: () => twice.slice(0, 1),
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
    name: 'mode-switches',
    model: by({
      slow: () => [run('sleep 1; echo a > one.txt', 5000)],
      write: () => [run('echo b > two.txt', 5000)],
      ask: () => [askFor('freely')],
    }),
    async run(s) {
      await s.start('a slow write');
      await s.calls('exec_command');
      // Codex keeps the sandbox a turn began in: the write goes through, and the row says so.
      await s.setMode(':read-only');
      await s.turnEnd();
      await s.send('write more');
      await s.turnEnd();
      await s.setMode(':danger-full-access');
      await s.send('ask for it');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'plan-mode',
    model: by({
      'plan it': () => [{ say: `Here it is.\n<proposed_plan>\n${thePlan}</proposed_plan>\n` }],
      shorter: () => [{ say: '<proposed_plan>\nJust write it.\n</proposed_plan>\n' }],
      Implement: () => [run('echo done > done.txt; echo written', 5000)],
      write: () => [run('echo no > no.txt', 5000)],
    }),
    async run(s) {
      await s.start('write it at once', { mode: 'plan' });
      await s.turnEnd();
      await s.send('plan it');
      await s.decision();
      await s.answer({ approved: false, message: 'shorter' });
      await s.decision();
      await s.answer({ approved: true });
      await s.turnEnd();
      await s.setMode('plan');
      await s.send('plan it again');
      await s.decision();
      await s.answer({ approved: false });
      await s.turnEnd();
      await s.send('plan it a last time');
      await s.decision();
      await s.interrupt();
      await s.history();
      // A page that ends between a plan and its approval still knows of it.
      await s.history(1);
    },
  },
  {
    name: 'plan-mode-left-behind',
    model: by({ 'plan it': () => [{ say: `<proposed_plan>\n${thePlan}</proposed_plan>\n` }] }),
    async run(s) {
      await s.start('plan it', { mode: 'plan' });
      await s.decision();
      await s.stop();
      // Codex keeps its plan mode with the conversation; the session is no longer in it.
      await s.setModeAsleep(':workspace');
      await s.resume('carry on');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'questions-in-plan-mode',
    model: by({
      choose: () => [{ call: 'request_user_input', args: { questions: [COLOUR, { ...COLOUR, id: 'why', header: 'Why', question: 'And why?' }] } }],
      cut: () => [{ call: 'request_user_input', args: { questions: [COLOUR] } }],
    }),
    async run(s) {
      await s.start('choose', { mode: 'plan' });
      await s.decision();
      await s.history();
      await s.answerQuestions({ 'Which colour?': 'Blue', 'And why?': 'It is calm.' });
      await s.turnEnd();
      await s.send('cut it');
      await s.decision();
      await s.interrupt();
      await s.send('go on');
      await s.turnEnd();
    },
  },
  {
    name: 'ask-user',
    model: by({
      several: () => [{
        call: 'ask_user', namespace: 'mcp__io_slothworks_orbital',
        args: { questions: [{ ...COLOUR, multiSelect: true }, { question: 'What is it called?' }] },
      }],
      // The next message is an answer in words to the question.
      words: () => [{ call: 'ask_user', namespace: 'mcp__io_slothworks_orbital', args: { questions: [{ question: 'Anything else?' }] } }],
    }),
    async run(s) {
      await s.start('ask several');
      await s.decision();
      await s.answerQuestions({ 'Which colour?': 'Red, Blue', 'What is it called?': 'Dusk' });
      await s.turnEnd();
      await s.send('ask in words');
      await s.decision();
      await s.send('No, go on.');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'background-commands',
    model: by({
      serve: () => [run('sleep 1; echo ready; sleep 3; echo bye; exit 3', 300)],
      forever: () => [run('echo up; sleep 300', 300)],
      foreground: () => [run('echo busy; sleep 300', 20000)],
    }),
    async run(s) {
      await s.start('serve it');
      await s.turnEnd();
      await s.taskList();
      await s.history();
      // It runs beside another turn, and ends after it.
      await s.send('meanwhile');
      await s.turnEnd();
      await s.allEnded();
      await s.taskList();
      await s.send('run it forever');
      await s.turnEnd();
      await s.stopTask();
      await s.allEnded();
      // An interrupt stops the turn and not its command.
      await s.send('in the foreground');
      await s.calls('exec_command');
      await s.calls('exec_command');
      await s.calls('exec_command');
      await s.interrupt();
      await s.taskList();
      await s.stop();
      await s.history();
    },
  },
  {
    name: 'subagents',
    model: (asked) => {
      if (asked.agent === '/root/asker') return asked.results.length > 0 ? [{ say: 'I was let.' }] : [askFor('from a subagent')];
      if (asked.agent === '/root/slow') return [{ sayForever: 'I will never ' }];
      if (asked.user.includes('wait') && asked.results.length === 0) return [spawn('asker', 'Ask for something')];
      if (asked.user.includes('wait') && asked.results.length === 1) {
        return [{ call: 'wait_agent', namespace: 'collaboration', args: { timeout_ms: 20000 } }];
      }
      if (asked.user.includes('leave') && asked.results.length === 0) return [spawn('slow', 'Take your time')];
      return [{ say: 'The main one is done.' }];
    },
    async run(s) {
      await s.start('start one and wait');
      await s.decision();
      await s.answer({ approved: true });
      await s.turnEnd();
      await s.send('start one and leave it');
      await s.turnEnd();
      await s.stopTask();
      await s.allEnded();
      await s.status('needs_input');
      await s.history();
    },
  },
  {
    name: 'compaction',
    config: 'model_auto_compact_token_limit = 100000',
    model: ({ user, results }) => {
      if (COMPACTING.test(user)) return [{ tokens: 300 }, { say: 'What was said so far.' }];
      if (user.includes('much')) return results.length > 0 ? [{ tokens: 5000 }, { say: 'It fits again.' }] : [{ tokens: 200000 }, run('echo much', 5000)];
      return [{ tokens: 4000 }, { say: 'Short.' }];
    },
    async run(s) {
      await s.start('a little');
      await s.turnEnd();
      await s.send('/compact and keep the names');
      await s.turnEnd();
      await s.send('read much');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'compaction-that-fails',
    model: ({ user }) => (COMPACTING.test(user)
      ? [{ refuse: 400, body: { error: { message: 'That is too long.', type: 'invalid_request_error' } } }]
      : [{ say: 'Short.' }]),
    async run(s) {
      await s.start('a little');
      await s.turnEnd();
      await s.send('/compact');
      await s.turnEnd();
      await s.send('still here?');
      await s.turnEnd();
    },
  },
  {
    name: 'hooks',
    hooks: {
      PreToolUse: 'echo "Not that command." >&2; exit 2',
      UserPromptSubmit: 'sleep 3',
      Stop: "echo '{\"systemMessage\":\"Mind the tests.\"}'",
    },
    model: by({ run: () => [run('echo hi', 5000)] }),
    async run(s) {
      await s.start('run something');
      await s.hookShown();
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'a-stop-hook-that-objects',
    hooks: { Stop: 'if [ -e seen ]; then exit 0; fi; touch seen; echo "Run the tests first." >&2; exit 2' },
    model: by({}),
    async run(s) {
      await s.start('finish');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'models-and-modes',
    model: by({}),
    run: (s) => s.offers(),
  },
  {
    name: 'rewind-and-fork',
    model: by({}),
    async run(s) {
      await s.start('first');
      await s.turnEnd();
      for (const text of ['second', 'third', 'fourth']) {
        await s.send(text);
        await s.turnEnd();
      }
      await s.stop();
      if (await s.place('first') !== null) throw new Error('the first message can be picked');
      const [second, fourth] = [(await s.place('second'))!, (await s.place('fourth'))!];
      if (!fourth.newest || second.newest) throw new Error('which message is the newest came out wrong');
      // What the user sees until the message is sent.
      await s.history(1, fourth.at);
      await s.goOnFrom(fourth, 'fourth, in other words', { dropsTurn: fourth.at });
      await s.turnEnd();
      await s.history();
      // The session holds the conversation while it is copied.
      await s.goOnFrom(second, 'second, in the copy', { copy: true });
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'rewind-refused',
    model: by({}),
    async run(s) {
      await s.start('first');
      await s.turnEnd();
      await s.send('second');
      await s.turnEnd();
      const second = (await s.place('second'))!;
      await s.send('third');
      await s.turnEnd();
      await s.goOnFrom(second, 'too late', { dropsTurn: second.at });
      await s.over();
      await s.history();
    },
  },
  {
    name: 'open-elsewhere',
    model: by({}),
    async run(s) {
      await s.start('mine');
      await s.turnEnd();
      const { id } = s;
      await s.takeOver('no, mine');
      await s.over();
      await s.stop(id);
      await s.takeOver('now it is');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'login',
    account: true,
    model: by({}),
    async run(s) {
      await s.account();
      await s.login({ cancelled: true });
      await s.login({ elsewhere: true });
      await s.account();
      await s.login({ as: 'other@example.com' });
      await s.account();
      await s.logout();
      await s.account();
    },
  },
  {
    name: 'limit-reached',
    account: true,
    model: ({ user }) => (user.includes('too much')
      ? [{ used: 100 }, { refuse: 429, body: { error: {
          type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_at: resetAt(), resets_in_seconds: 3600,
        } } }]
      : [{ used: 43 }, { say: 'That is done.' }]),
    async run(s) {
      await s.login();
      await s.start('a little');
      await s.turnEnd();
      await s.send('too much');
      await s.turnEnd();
      await s.history();
      // As when the wait is over.
      await s.send('go on');
      await s.turnEnd();
    },
  },
  {
    name: 'login-lost',
    account: true,
    model: ({ user }) => (user.includes('later')
      ? [{ refuse: 401, body: { error: { message: 'Your session has ended.', code: 'token_expired' } } }]
      : [{ say: 'That is done.' }]),
    async run(s) {
      await s.login();
      await s.start('now');
      await s.turnEnd();
      s.loginLapses();
      await s.send('later');
      await s.turnEnd();
      await s.account();
      s.loginRenews();
      await s.login();
      await s.send('go on');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'pictures',
    account: true,
    model: by({
      draw: () => [{ call: 'imagegen', namespace: 'image_gen', args: { prompt: 'A hill at dusk' } }],
      try: () => [{ call: 'imagegen', namespace: 'image_gen', args: { prompt: 'A forbidden hill' } }],
    }),
    async run(s) {
      await s.login();
      await s.start('draw a hill');
      await s.turnEnd();
      await s.send('try another');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'mcp-servers',
    mcpServers: true,
    model: by({}),
    async run(s) {
      await s.start('something');
      await s.turnEnd();
      await s.mcpServers();
      await s.loginToMcpServer('locked');
      await s.switchMcpServer('open', false);
      await s.send('something else');
      await s.turnEnd();
      await s.mcpServers();
      await s.switchMcpServer('open', true);
      await s.reconnectMcpServer('open');
      await s.send('and again');
      await s.turnEnd();
      await s.mcpServers();
    },
  },
  {
    name: 'skills-and-context',
    skills: { greet: '---\nname: greet\ndescription: Says hello\n---\nThe way to greet.\n' },
    model: ({ user, whole }) => [{ tokens: 5000 }, { say: `Asked "${user.split('\n')[0]}", knowing the way: ${whole.includes('The way to greet')}` }],
    async run(s) {
      await s.start('hello');
      await s.turnEnd();
      await s.asked();
      await s.send('/greet Ann');
      await s.turnEnd();
      await s.send('/nothing of the kind');
      await s.turnEnd();
      await s.history();
    },
  },
  {
    name: 'helper-queries',
    files: { 'AGENTS.md': 'Always answer in verse.\n', 'notes.txt': 'the notes\n' },
    config: 'web_search = "live"',
    model: ({ user, results, tools, whole, model, effort }) => {
      if (user.includes('look')) return results.length > 0 ? [{ say: `It says: ${results[0].trim().split('\n').at(-1)}` }] : [{ say: 'Looking.' }, run('cat notes.txt; echo more >> notes.txt; tail -1 notes.txt', 10_000)];
      if (user.includes('fail')) return [{ refuse: 400, body: { error: { message: 'Not this one.' } } }];
      if (user.includes('session')) return [{ say: 'I am the session.' }];
      return [{ say: [
        `${model} at ${effort}, with ${tools.length === 0 ? 'no tools' : tools.join(', ')}`,
        `the project's instructions: ${whole.includes('in verse')}`, `the asker's: ${whole.includes('You name things')}`,
        `the conversation: ${whole.includes('I am the session')}`,
      ].join('; ') }];
    },
    async run(s) {
      await s.ask({ prompt: 'a name, please', systemPrompt: 'You name things.', small: true });
      await s.ask({ prompt: 'look around', systemPrompt: 'You review.', looksAround: true });
      await s.ask({ prompt: 'fail', systemPrompt: 'You name things.' });
      await s.start('a session');
      await s.turnEnd();
      await s.ask({ prompt: 'a handoff, please', model: 'gpt-6-sol' }, true);
      // Nothing of it is in the conversation.
      await s.history();
    },
  },
  {
    name: 'usage',
    model: ({ user, results, agent, whole }) => {
      const took = { input: 4000, cached: 3000, written: 500, output: 200, reasoning: 150 };
      if (REVIEWING.test(user)) return [{ say: JSON.stringify({ risk_level: 'low', user_authorization: 'high', outcome: 'allow', rationale: 'Fine.' }) }];
      if (agent !== undefined) return [{ took: { ...took, input: 3600 } }, { say: 'I looked.' }];
      if (COMPACTING.test(whole.slice(-2000))) return [{ tokens: 5000 }, { say: 'The summary.' }];
      if (user.includes('long')) return [{ took: { ...took, input: 300_000 } }, { say: 'It was long.' }];
      if (user.includes('agent') && results.length === 0) return [spawn('reader', 'look')];
      if (user.includes('agent') && results.length === 1) return [{ call: 'wait_agent', namespace: 'collaboration', args: { timeout_ms: 20_000 } }];
      if (user.includes('reviewed') && results.length === 0) return [askFor('fine')];
      return [{ took }, { say: 'That is done.' }];
    },
    async run(s) {
      await s.start('a cached one', { mode: 'approve-for-me' });
      await s.turnEnd();
      await s.send('a long one');
      await s.turnEnd();
      await s.send('have an agent look');
      await s.turnEnd();
      await s.send('something reviewed');
      await s.turnEnd();
      await s.setModel('no-such-model', 'high');
      await s.send('a model without a price');
      await s.turnEnd();
      await s.send('/compact');
      await s.turnEnd();
      await s.stop();
      await s.goOnFrom(await s.place('a long one'), 'after going back');
      await s.turnEnd();
      await s.usage();
    },
  },
];
