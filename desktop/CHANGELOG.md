# Changelog — Orbital desktop (Mac, Windows, Linux)

All notable changes to the desktop app. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow `version` in `desktop/package.json`.

## [Unreleased]
### Added
- Standing agents (experimental): an agent that wakes by itself, works a round nobody has to watch, and leaves you results. Say in any session what should be looked after, and approve the card. It works on a schedule or all the time, in a branch of its own, never merges or releases, and leaves you the share of your limit you choose. Your agents and what they did are in the sidebar under STANDING. Turn it on in Settings → Experimental → Standing agents.
- Harness: a session that is asked for work one of your templates describes offers to start it, on a card with its steps and the commands they run. In the template you choose whether it asks you, starts by itself, or agents leave it alone. Templates you already have stay as they were until you turn this on in them; one an agent wrote is offered once you save it.
### Changed
- Standing agents: a round's commands are checked as each program runs, so a wrapped merge or push is refused too. A round leaves unfinished work in its folder instead of committing it, and a change you make to an agent narrows a round that is running.
- Harness: a session can no longer approve its own gate, remove its own harness or change how it runs. Only you can.

## [0.61.1] — 2027-01-02
### Fixed
- Long conversations open faster, and a new message no longer makes Orbital read the whole conversation again. On the largest ones everything used to stop for a second or more.

## [0.61.0] — 2027-01-01
### Added
- Crew (experimental): change a crew that already runs. Edit crew… in its menu changes its roles, how many members it may have and what the lead is told; Remove… on a member ends it and frees its place.
- Crew (experimental): what Orbital tells the lead is one line in the conversation; click it to read it whole.
- Crew (experimental): a role can run on Codex, in a crew that Claude leads. Codex's own sandbox keeps the member to the folders it was given, its commands too.

## [0.60.0] — 2027-01-01
### Added
- Planets keep their places (experimental): on the Planets map, drag a planet and it alone moves, stays there and is there after a restart; the others make room for it. Drag a tag's name to move the whole tag. Planets also stand closer together. Turn it on in Settings → Experimental → Planets keep their places.
### Changed
- Session notes open folded, as a list of titles; click a title to unfold the note, and again to fold it. A note opened from the transcript is unfolded already.
- Houston listens as soon as you open it, as on the phone; start typing or paste and it stops listening. Go to another window and what you said so far waits in the field. Settings → Houston → Listen as it opens turns this off. Speaking needs Dictation.
### Fixed
- Planets hold still on the map: when a session changes state, starts an agent or joins a tag, the others stay where they are instead of flying across the tag and back. Neighbours move aside only as far as they have to, and a planet you let go of stays where you put it.

## [0.59.0] — 2026-12-31
### Added
- Groups (experimental): put the sessions of one task together, and they take one place on the map: a small galaxy on Planets, a stack of cards on the Desk, one row that unfolds in the sidebar. It says whether something in it works, waits for you or is done. ⇧-click sessions and press Group, or hold one over another; open the group to see its sessions alone, and drag one to the edge to take it out. Ungroup lets them go on side by side; End group asks first and can be undone. Turn it on in Settings → Experimental → Groups.
- With Groups on, a session that another one starts joins its group, or the two make a new one. Settings → Sessions turns the second part off.
- Crew (experimental): give a larger task to a team that is one body on the map. You talk to its lead, which splits the work among members with roles you approve and puts the results together; what a member needs your OK for shows at the lead. Turn it on in Settings → Experimental → Crew. Claude sessions only.
- Settings → Crew templates keeps the make-up of your crews: roles with instructions, a model, what they may write and where. Two come ready to change, and a role can start from one of your Claude agents.
- Houston: say or type what you want, and Orbital does it — start a session, find and open one, send it a message, tag, pin, rename or end it, or several of these at once. Ending a session, deleting a tag and several steps at once always wait for your click; what can be taken back has Undo, a message once sent does not. Off by default: Settings → Labs → Houston, then the button beside Search or ⌘⇧K (Alt+Shift+K on Windows and Linux). Speaking needs Dictation.
### Changed
- On the phone, the top of an open session is down to its title, what it is doing and small counters; the rest is in Session details, behind the title. It comes with the phone app's own update.
- Updated dependencies.
### Fixed
- New session opened to start a session again without a worktree keeps that session's model instead of going back to the default one.
- Dictation follows your vocabulary from the next recording on, and a word misheard once no longer keeps coming back in the recordings after it.

## [0.58.0] — 2026-12-30
### Added
- Settings → Sessions → Compact automatically at: choose how large a Claude session's context may grow before it is summarised — the model's full window, a size of your own, or Claude Code's default.
- Hide the sessions of a device that is offline: right-click one, or use the button in its header, where End was. With more of them there you choose this one or all. They leave the map and the sidebar and come back by themselves once the device is online; its chip in the sidebar shows them sooner.
- Going back to a session shows its conversation at once, while the newest messages load. Settings → General → Sessions kept ready sets how many sessions this covers, 10 unless you change it, or turns it off.
- A conversation that takes a moment to load shows an orbiting moon instead of an empty panel.
- A finished session can say that its work is in a pull request: DONE · PR, DRAFT or MERGED, with + CHANGES when something in the folder is not in it yet. On the map (with dots, when you point at the planet), in the sidebar, in the session's header and in notifications. Off by default: Settings → Appearance → Pull request beside DONE. Needs the gh CLI.
### Changed
- Settings → Labs holds only the switches. Once a feature is on, its settings are with the rest: Dictation, Views and Browser bridge have their own sections, and the fork and handoff instructions are in Sessions.
- Settings uses the height of the window, and closes with a click outside it.
- In Settings' sidebar, a line separates Send feedback from the list of sections that scrolls above it.
- Claude Code started compacting most 1M-token models at about 400k tokens. Orbital goes back to using the full window, as it did before, unless you set a size in Claude Code yourself; a message on the map says so once and lets you choose otherwise.
- The context gauge measures against the size at which the session really compacts, so a session about to compact shows as nearly full.
- `/autocompact` is no longer offered in Orbital, where it would change nothing in the running session. Typed anyway, it is not sent and points you to the new setting.
### Fixed
- The buttons in Dictation's settings are the same size as everywhere else in Settings.
- New session opened from a session in a worktree starts in the repository, not in that session's worktree. Whether it gets a worktree of its own is up to the Worktree switch.
- Opening a session with many subagents and images no longer freezes Orbital for several seconds each time you come back to it.
- Removing a worktree with many files no longer stops halfway and leaves a folder with part of its files gone.
- A session cannot be started or continued in a worktree while it is being deleted, and a worktree another session has just started in is kept.
- Switching to another session just after Orbital reconnects no longer empties its conversation.
- Going back to a session while it is being rewound no longer brings the rewound messages back.
- A session in a git submodule is no longer shown as a worktree of the repository around it.
- Opening a session that is working no longer misses a message that arrives at that very moment.

## [0.57.1] — 2026-12-30
### Fixed
- Orbital's server no longer runs out of memory and stops, interrupting your sessions, when one session has hundreds of subagents. Such a session no longer makes Orbital freeze for seconds each time it writes something either.

## [0.57.0] — 2026-12-30
### Added
- Orbital tells you when a newer Claude Code is out: one message on the map per version, with both versions and the command that updates your installation to copy. The Settings sidebar shows the same beside the Claude Code version, and when it last checked. Orbital never updates Claude Code itself.
- Labs → Dictation, on a Mac with Apple silicon: a mic in the composer and in New session's first prompt. Speak, press Done, and the text lands where your caret was, transcribed on your Mac rather than by an online service. Record again replaces what was just dictated; send when done sends it after a few seconds you can cancel in. Turning it on downloads the speech model once; macOS asks for the microphone the first time you use it.
- Codex sessions (experimental): start and follow sessions that run on OpenAI's Codex, next to your Claude ones. Turn them on in Settings → Experimental → Providers other than Claude; Codex has to be installed. New session then offers the provider, its models, effort levels and permission modes, and opens on what you last used in the folder. While a Codex session is there, every session says which provider it runs on. Switched off, Codex sessions leave the screen and keep running, and Settings says how many still do.
- In a Codex session you can approve what leaves its sandbox, with what it needs and why; let it plan first and approve the plan; answer its questions; follow and stop its background commands and subagents; switch its model, effort and mode; rewind, fork and hand it off; send it pictures and see those it makes; use its skills from `/`; and manage its MCP servers, except for adding, editing and removing them.
- Codex sessions you have in a terminal or an editor are on the map too, to read. Close one there, take it over, and go on in Orbital.
- Codex has profiles, like Claude: each its own login and plan. Log in or switch the account from Orbital, in the browser or, on another device or where the browser cannot come back to Orbital, with a code. Limits shows each account's windows under its provider, and a session stopped by a limit can go on by itself once it resets.
- Codex sessions have stats: busy time, tokens and a cost, for the session and for each message you sent. The cost is an estimate from OpenAI's public price list. With sessions on more than one provider, Stats can be filtered by provider, and the cost opens into a table that says how much of it is an estimate and how many sessions have no price.
- Titles, handoffs, narration and reviews of a Codex session are written by Codex. Orbital sends nothing of it to Claude, nor the other way round.
- A message that another session sent says which session it is from, instead of looking like your own. This is for Claude sessions too, and works between your devices once each has this version.
### Changed
- Updated dependencies, including the Claude Agent SDK.
### Fixed
- The Claude Code version in Settings follows an update without restarting Orbital, and new models show up in the menus once Claude Code is updated.
- Ending a session and its worktree from two devices at once no longer leaves an error about a worktree that is already removed.
- On Windows, restarting the server waits until the old one has fully closed, not only until it stops answering.

## [0.56.1] — 2026-12-23
### Fixed
- The `#` mention list no longer jumps back to its top while you scroll it.

## [0.56.0] — 2026-12-21
### Added
- Type `#` in the composer to mention a session, a tag, a device, a profile or a model, picked from a list. The mention stays ordinary text the agent can act on, so a session asked to start others can be handed the exact tag, device, profile and model.
- A mention of a session in a sent message opens that session when clicked.
- Copy session ID in a session's right-click menu, above Copy path.
- A session asked to start another one can now give it tags and a profile by name, not only a folder, a model and a device. Without them the new session takes its tag and profile from the one that started it, as before.
- A tag rule's path pattern is coloured as a regex while you edit it — anchors, groups, quantifiers, character sets and escapes stand apart from the path itself.
- Labs → Armed alert: a bell on a session rings once, with a sound you can hear from the next room, at the moments you pick — when the session stops working, when chosen steps of its harness checklist are done, when the whole checklist is done. Each moment rings once and is gone. It rings on this computer and on your paired phones, except where you are already looking at that session.
- With Armed alert on, the agent can suggest a moment to ring for; nothing is armed until you press Allow on its card. The agent cannot arm or ring anything itself.
- With Armed alert on, a harness template can mark steps to ring. Starting a harness from it shows which steps will ring, and you can switch any of them off for that run.
- Settings → Notifications → Armed alert picks the sound on a Mac, from the system's own sounds. On Windows and Linux the system's notification sound plays.
- Hovering the path or branch in a session's header says in words whether it is a worktree or the main checkout, with the full path and branch. A click or right-click copies the path or branch name, opens the folder in VS Code or shows it in Finder.
### Changed
- A session's stats page now lists the messages you sent, each with its time, its split and its cost, and opens into the steps the agent took for it. The list runs the full height of the page, and a panel beside it shows the session's tools and subagents. A small chart shows how the context grew message by message.
- The quick stats dialog names its slowest messages by their text instead of numbered turns.
- On Stats, the tool leaderboard shows ten tools across the full width.
- A plugin's MCP tools are named without the `plugin_` prefix in Stats: `playwright.browser_click`.
- Updated dependencies, including the Claude Agent SDK.
### Removed
- Findings, from Stats, the session's stats page and the quick stats dialog.
### Fixed
- A harness input whose name says "(optional)" is optional: it no longer has to be filled in before the session can start.
- Windows: with more than one Linux distribution in WSL, Orbital runs in the one where Claude Code is installed, or asks which one to use and remembers it. Before, it took the first one it found, and could fail to start by trying to install its server into the wrong one.
- Windows: Orbital's server installs into WSL even when that distribution does not mount the Windows drives.
- Windows: Browse… opens the Windows folder dialog, as it opens Finder on the Mac, starting in your Windows home folder; before, it showed Orbital's own folder list opened in the Linux home.
- A tag rule's path pattern written between slashes, like `/orbital/`, now reads the slashes as regex delimiters, so it matches the project's own folder too and New session picks its tag.
- A planet no longer sometimes comes up on the map without its name under it.

## [0.55.0] — 2026-12-13
### Added
- Labs → Session notes: the agent keeps notes for you in a session — a procedure, a command, where something lives. A chip in the session's header opens them beside the session panel, where you read, copy and delete them, and a deleted note can always be brought back. Ask it to save one, or it saves one itself, sparingly; each note says which.

## [0.54.0] — 2026-12-12
### Added
- Orbital for Windows, as a preview: the same window and map as on the Mac. Sessions run inside WSL, and the app installs and updates its own server there. The installer is not signed, so Windows warns before the first run. Its updates are: the app installs one only when it carries Orbital's own signature.
- Orbital for Linux desktops, as a preview: the `orbital-desktop` package opens the window on Ubuntu and installs the `orbital` server package with it.
- On Windows and Linux, shortcuts use Alt where the Mac uses ⌘, so the same key under the thumb works on both. Settings → Shortcuts can switch them to Ctrl.
### Changed
- The `orbital` server package for Ubuntu now carries the web app and serves it on the server's own `127.0.0.1` port.

## [0.53.1] — 2026-12-10
### Fixed
- The "Folder gone" strip is no longer covered by the editor's or the browser's selection row above the composer.

## [0.53.0] — 2026-12-08
### Added
- A worktree session's menu offers Move to the main checkout: the session continues in the repository from its next message, and the worktree stays. A session can also be asked to switch folders itself, and then actually moves when its turn ends instead of only believing it did.
### Fixed
- Writing to a session whose folder was removed (a worktree deleted after its PR merged, say) no longer fails with a misleading error about the Claude Code binary and libc. The message is kept, and Orbital offers to restore the worktree on its branch or to continue in the repository, then sends it.

## [0.52.0] — 2026-12-03
### Added
- A phone that taps a notification sent while it was asleep is told which session it was, so it opens that session.
- Settings → General → Editors shows which editors Orbital is connected to and the folders they have open. With none connected, it says what the composer gets from VS Code or a JetBrains IDE and links the Claude Code extension each of them needs.
- Labs → Fork and handoff: right-click a session to fork it — a new session with a copy of the whole conversation while the original keeps running — or to hand it off — the session writes what it is doing and what is left, a new session starts from that with a clean context, and the original ends. Either one takes an optional note, can start on another device of the group, and can be done by a session itself through Orbital's tools.
### Changed
- Updated dependencies, including the Claude Agent SDK.
- Clear asks before starting a new session whenever the session has an unfinished harness, even if you turned the confirmation off; you choose there whether the harness goes on in the new session.
- A dev server or watcher an agent leaves running keeps running until you or the agent stop it, or the session ends; Claude Code no longer stops it after 30 minutes.
- A test suite or build an agent waits on is stopped after 10 minutes unless the agent asks for longer, at most 30 minutes, so a hung one no longer keeps the session busy for half an hour.
- New session's model field is always one row of cards again: the models this profile used most recently, then Other, which lists every model the account offers and takes a custom model ID. How many cards show depends on the window's width.
### Fixed
- An image or file a session named from the project root opens and shows in the session's media even after the agent moved several folders deep, instead of reading as no longer on disk.
- A session running on another Mac in your group shows how full its context is, on the map and in its detail, even when this Mac has never used that model.
- While a reply is coming in, scrolling up holds the transcript where you put it instead of being pulled back to the bottom.
- The transcript no longer drops the older messages you scrolled up to when the connection to the server comes back.
- Sessions started from Orbital get the Artifact tool, and report Claude Code's own running state, as they were meant to; a session started under a Claude directory missed both.
- New session and the model switcher show the models your Claude Code offers right now: a model added by a CLI update appears without reloading the window.

## [0.51.0] — 2026-11-30
### Added
- Settings → Devices: the group's primary can make another Mac or server in the group the primary (⋯ → Make primary… on its row), so you can move to a new Mac without breaking the group up and pairing every device again. A Mac or server that can't take the role yet says why in the same menu. On a server, `orbital devices handover <name>` does the same.

## [0.50.0] — 2026-11-23
### Added
- A tips button on the map, above the error log, shows short hints about what Orbital can do, one at a time or all together. A quiet dot on it means there is a tip you have not seen yet.
- /context answers as a report: one line in the transcript with how full the window is, and a click opens a dialog with a chart of what fills it and the heaviest MCP servers, memory files, agents and skills; it opens by itself for a /context you send. A click on the context bar in the session's header opens the same report without typing anything, freshly counted for a running session and the last one for an ended or terminal session. The CLI's printout is still there under As text.
- Labs → Views: a session can show its answer as a small live page in the transcript, a chart, a table, a picker or a form, drawn in your colours. A view can ask you to pick or fill something and wait for it, fetches live data only from domains you allow, and is listed in the session's media, where it opens full size.
### Changed
- Times in a transcript show the date when they are not from today (`Sep 12, 09:05`); today's stay `14:32`. The same goes for the media viewer.
- Updated dependencies, including the Claude Agent SDK.
### Fixed
- New session with a harness no longer opens with its top cut off when the options before it had been scrolled down.
- After you log in again from a session, the "Logged in" line shows above the message Orbital sends to continue, not below it, so the chat no longer looks like it is waiting for you while the session already works.
- A file name pressed in a transcript finds a file at the top of the project that git ignores, such as `CLAUDE.local.md` or `.env`, instead of saying there is no file by that name.

## [0.49.2] — 2026-11-16
### Changed
- New session grows taller in a tall window, up to 1000 px: the extra room goes to the first prompt, or to the template list with a harness. With many options open, they scroll on their own and the first prompt stays in view.
- Updated dependencies, including the Claude Agent SDK.

## [0.49.1] — 2026-11-11
### Changed
- New session is as large as your window allows, up to 1120 × 812, and the same size with or without a harness; in a small window it fills the window.

### Fixed
- New session → With harness…: the worktree's branch and base fields no longer show through the harness step and overlap its inputs.
- New session → With harness…: an input's hint shows whole under its label instead of being cut off, and the label stays on one line.

## [0.49.0] — 2026-11-11
### Added
- New session → With harness…: start a session straight on a harness template, its inputs filled in the dialog, without a first prompt; anything you write there goes to the first step as a note. Shown while Harness is on.
- Settings → Labs → Progress list: a session can be started with a progress list, the agent's own list of what it is going to do and how far it has got, shown beside the session, as a figure next to its name on the map, and in the transcript whenever the agent adds or drops an item and says why.

### Changed
- New session in a worktree closes at once: the session appears right away as SETTING UP while its worktree is made, starts on its own when it is ready, and anything you write meanwhile is queued. If the worktree cannot be made, the session stays as NOT STARTED with Try again, Without a worktree, Copy prompt and Discard.
- End session with “Also remove worktree” closes as soon as the session has ended; the worktree is removed in the background, and if that fails you see it in the error log.
- Updated dependencies, including the Claude Agent SDK.

## [0.48.0] — 2026-11-07
### Added
- Settings → Labs → Browser bridge: an extension for Chrome, Arc and other Chromium browsers sends what you select in a page, or a screenshot you take, to the session open in Orbital, and a session can take a screenshot of the browser when it needs to see the page.
- Sessions started in Orbital can open your private claude.ai artifacts (a migrated Claude Design project, say) from a link, without sharing them publicly.

### Fixed
- The sidebar's collapse and expand buttons show their arrows in the middle of the button.
- A wide image named in Claude's reply shows at its own proportions instead of squeezed sideways.
- In a session's MCP servers dialog, + Add server stays on one line; a long session title in the footer is cut short instead of squeezing the button.

## [0.47.2] — 2026-11-05
### Fixed
- End session: “Also remove worktree” no longer unticks itself after you press End; while the session ends and the worktree is removed, the button says “Ending…” and the rest of the dialog waits.
- End session: the session's name sits on its own line, so a long one no longer breaks up the sentence.

## [0.47.1] — 2026-11-04
### Changed
- New session: Profile and Tag move to the right column, beside Model and Permission mode; the left column keeps where the session runs.
- New session: with more models than fit in two rows of tiles, Model becomes a dropdown.
- New session: Work in a worktree starts the way you last left it in that repository.
- New session no longer jumps taller when it learns the directory is a git repository; the worktree switch unfolds into place.

## [0.47.0] — 2026-11-03
### Added
- Click a cluster's name on the map to fit that tag's planets in the view, the way ⌘F fits the whole map.
- Settings → Sessions → Rules for session names: your own rules for the names Orbital writes (a language, your tracker's ID first), added to its own.
- Settings → Updates → Experimental updates puts every Mac, Ubuntu server and the phone of your group on each new release a few days before everyone else. Turning it on asks once; turning it off keeps your version until the regular release catches up. On a server: `orbital experimental on|off`.
- Releases now reach everyone a little later: each one goes to experimental updates first.
- New session can start a session in its own git worktree, so two sessions in one repository stop switching each other's branch and mixing their files. The switch turns on by itself when another live session already works in that checkout. Orbital names the branch from your first prompt unless you type one, lets you pick the base (the main checkout's branch, for stacked work), and copies your local `CLAUDE.local.md` and settings into the new worktree. Ending a session in a worktree offers to remove the worktree; the branch always stays.
### Changed
- The maximised viewer fills the window: an image or a PDF page grows to fit the space (never past its own size) and sits centred in it, with its caption always just above the strip of the conversation's images.
- New session is wider and has two columns, so the first prompt stays in view without scrolling.
- Session names Orbital writes are longer and say more about the work, and start with the task's ID (CU-…, ABC-123, #183) when your message names one.
### Fixed
- Clicking a page in a PDF's page list in the maximised viewer turns to that page instead of closing the viewer.
- A session started with a harness keeps its name when you first reply in it, instead of being renamed after your reply ("yes", say). It is named once, from the harness it follows.

## [0.46.0] — 2026-11-01
### Added
- A right-click on selected text in a transcript or a viewer offers Copy, and a right-click in the composer or any text field offers Cut, Copy, Paste and Select All.
- A file name Claude writes on its own in a code chip, like `findAll.ts`, opens when you click it; when several files have that name, you pick one from a short list. Right-clicking any file path in a session opens a menu to copy its full or relative path, open it in each connected editor, show it in Finder or mention it in your reply.
- New session: click into the project directory field to see the ten most recent directories, and type any part of a path to find every directory a session has run in. The RECENT chips stay.
- A quiet row under the transcript says when a project's hook has held a session for a couple of seconds, naming the hook, its tool and, when it is clear which ones run, its commands. A Stop hook's row (a check such as tests or a typecheck after an answer) has a Cancel that stops it; a message sent meanwhile waits for the hook, as in the terminal, is marked as waiting in every open window and on the phone, and Cancel answers it at once. A cancelled hook reads "Stop hook cancelled." instead of "Request interrupted by user".
### Changed
- Sessions Orbital runs now use a newer Claude Code, with its fixes for subagents reaching their tools, shell commands left running after a session ends and transcripts saved out of order.
- The Archipelago map (Experimental) catches up with Planets: ships show the Claude directory mark, the device name and an offline device's age, a waiting limit's pill and a steady NEEDS YOUR OK; an offline device's ship rests at half strength, and the camera follows the selected ship when its island moves; a ship also shows a login wait, and an offline device's ship stays by its island when the island moves.
### Fixed
- A session's panel no longer fails to open with an error when its harness log holds an entry this version does not know.
- Images reach the phone as small previews, about a third of their old size, and images an agent saved to disk do too instead of at full size, so the phone's gallery and transcript thumbnails load much faster.
- Orbital installed on Ubuntu makes the same small previews for the phone; before, it sent every image at full size.
- A message you send while a session is still busy (a Stop hook running, say) no longer disappears from its transcript when you switch to another session and back.
- A message you send while the agent is still working and that it takes into the running turn now shows in the transcript after reopening the session, instead of missing there.

## [0.45.1] — 2026-10-29
### Fixed
- A planet keeps its tag colour whatever its state: a finished or interrupted session no longer gets a green or red ring, and a session waiting for your answer has a core in its tag colour instead of amber (before 0.45.0 it was white). The amber ripple around a waiting planet stays.
- What's new lists every version since the one you last ran, so updating past a release no longer hides its changes.

## [0.45.0] — 2026-10-29
### Added
- Settings → Appearance can make the text larger, across the app and on its own for the session transcript. Spacing and the map's labels stay as they are. Thanks to @N0x1k for the idea.
- Settings → Appearance → Colours: pick a palette for the whole app — Albedo for a bright room, Event Horizon for more contrast, and palettes after Solarized, Monokai, Dracula, Nord, Gruvbox and One Dark — or follow macOS's light and dark mode with a theme for each.
### Changed
- In Settings → Devices, what each other device may do on this Mac is folded under one line saying how much is allowed; click it to see and change the toggles.
- Dragging the pointer across buttons, labels or the sidebar no longer selects their text, and icons no longer lift off as a drag image; the transcript, the message box, the file and skill viewers, task output, error detail and commands stay selectable, and an image still drags out of the full-size viewer.
- Plan limits lists an account's directories under the device each one is on, and a directory with the same mark on two devices shows its tile once.
- Updated dependencies, including Electron.
- Muted text and small captions are a little brighter, so they are easier to read, and a context gauge past its critical line shows its number in white beside the red bar.
- On the map, a session waiting for your answer has a steady amber core instead of a blinking white one, a finished session a green ring, and an interrupted one a dashed red ring; cluster names are easier to read.
- Harness, Terminal, checking reports with Claude and plan limits as suns are out of Labs: Harness and Terminal have their own sections in Settings with the switch on top, the report check is in General, the suns in Appearance → Map. Each stays off until you turn it on.
- Settings → Appearance no longer shows a preview under Default planet size; the map shows the size.
### Fixed
- A plan-limit sun for an account with only a spending limit, as on an Enterprise plan, now shows the money spent and eclipses by its share of the limit, instead of empty 5-hour and weekly readings.

## [0.44.0] — 2026-10-27
### Added
- The floating sloth slowly tumbles as it drifts; rest the pointer on it and it stops to say a famous line from films and books. Thanks to @N0x1k for the idea.
### Changed
- The image menu's rows and the session menu's Copy path carry icons, like the rest of the menu.
- Updated dependencies, including the Claude Agent SDK.
### Fixed
- Typing ``` and starting a new line in the message box opens a code block, as it already did after a space.
- The selection in VS Code keeps reaching Orbital after something else connects to the editor, instead of stopping until Orbital is restarted.

## [0.43.0] — 2026-10-26
### Added
- Right-click an image in the full-size viewer to copy it, copy its file's path or show the file in Finder.
### Fixed
- A long file path in a message wraps with the sentence around it, instead of jumping onto a centred line of its own.

## [0.42.1] — 2026-10-25
### Changed
- Planets of one tag gather in a looser, offset cluster with uneven gaps, instead of lining up in rows and columns.
### Fixed
- A tag's name on the map keeps clear of the planet under it at every zoom, and rises when that planet's subagents widen it.

## [0.42.0] — 2026-10-25
### Added
- Right-click a planet, a Desk card or a session in the sidebar for a menu of what you can do with it: open, rename, retag, pin, copy its path, clear, end and more — without opening the session first.
- Tags in the session list's filter turn on and off with a click, several at once; Clear turns them all off and replaces All.
- Drag tags to put them in your order, in the session list or in Settings → Tags & rules; every tag list follows it.
- Create a tag right from New Session with + New tag.
- ⌘-click a tag to show only that tag.
- Changing the filter animates the session list, and a change to your tags shows at once in every open window and on your phone.
- Your habits in Settings — default model and permission mode, what the map and header show, the map's look, Labs switches and more — are now the same on every Mac and server in your group: change one anywhere and the others follow when they are online. Paths, layout, notifications and history cleanup stay per Mac. In a group with several Macs, the first time they connect after updating, the other Macs take the shared settings of the Mac that manages the group, unless you change one after updating; a Mac that joins a group takes the group's settings.
- Your tags are now the same on every Mac and server in your group: creating, renaming, recolouring or deleting one on any Mac does the same on the others, and tags of the same name become one; each Mac's default tag takes the name of the one on the Mac that manages the group. Tag rules and where a tag's planets sit on the map stay per Mac.
- With another Mac or server in your group, Settings marks which settings the group shares and which stay on this Mac, and names any Mac or server too old to share them. Review answers before sending moves to Settings → Permissions.
### Fixed
- A long link, path or word in a message wraps onto the next line instead of pushing the conversation sideways.
- A tag's name on the map sits centred over its whole group of planets, instead of over whichever planet happens to be highest.
- A subagent's detail names its model as soon as the agent takes its first step, instead of only once it writes text, often at the very end.
- In a short window, the end of a Settings section is no longer cut off below the window's edge; the section list scrolls when it does not fit, with Send feedback kept in view at its foot.
- With two or more profiles, a planet's name on the map always shows its profile's letter, at every zoom; it used to appear only after zooming in, and the letter now sits in the middle of its tile.
- A question answered on the phone, in a terminal or before a reload now shows as answered, with the answer given, instead of as an unanswered card.

## [0.41.0] — 2026-10-23
### Added
- A session you start in Orbital gets a short name from its first message, instead of the first sentence cut off. Turn it off in Settings → Sessions.
- Take over a session running in a terminal: Orbital quits the CLI there and the conversation goes on in Orbital. If the terminal is in the middle of a turn, it asks first.
### Changed
- Question cards no longer send with the last answer: you can go back and change any answer, and nothing is sent until you press Send on the review. Settings → Sessions → Review answers before sending turns the review off; changing answers works either way.
- A session's subagents share at most three orbits around its planet instead of one ring each, spaced so they never touch; Settings → Experimental sets the number.
### Fixed
- Regenerating a session's name no longer shows it as in progress on every other session you open meanwhile.
- Copying code selected in the file viewer no longer copies the line numbers with it.
- An Orbital session reopened in a terminal is read-only while the terminal holds it, instead of offering a mode switch and End that did nothing, and it stays on the map when the terminal quits.

## [0.40.0] — 2026-10-21
### Added
- When a profile loses its login, the session says so in place and offers Log in; Orbital runs the sign-in, and every session that stopped on it continues by itself. Claude Design's sign-in works the same way.
- Settings → Profiles shows each profile's account and Claude Design sign-in, with Log in and Switch account; logging in from another device works by pasting the code the sign-in page shows.
### Changed
- Claude directories are now called profiles, and have a Settings section of their own.

## [0.39.0] — 2026-10-21
### Added
- VS Code: the files you have open there come first in @ completion.
### Fixed
- ⌥-clicking a path opens it in VS Code, on its line; it used to do nothing there.
- With the same project open in WebStorm and VS Code, Orbital follows the editor you last selected in, and keeps the other one when you close either.

## [0.38.1] — 2026-10-21
### Fixed
- A session interrupted (by Esc or by Orbital restarting) is no longer renamed to "[Request interrupted by user]"; sessions already named this way are named again from what you wrote.

## [0.38.0] — 2026-10-20
### Added
- Report an error from the error log, or send feedback from Settings, as an issue on Orbital's GitHub: you review the title and text first, see similar issues already filed, and with gh it is created straight from Orbital (otherwise GitHub opens in your browser, filled in). A reported error remembers its issue.
- Labs → Check reports with Claude: before you send a report, Claude reads it next to the newest issues and says which look like the same thing.
- Without gh, Orbital says once what it adds and offers to install it; Settings shows the command next to the pull request switch and can run it in an Orbital session.
### Fixed
- Dialogs no longer jump: the error log keeps its place when an entry goes, the entry fades and the rest slide up, and a dialog's size changes glide.
- The card over a plan-limit sun is wider, so a reset and its estimate stay on one line.

## [0.37.0] — 2026-10-20
### Added
- Limits says, under each window, when it runs out at your current pace, or that it lasts until the reset, and groups the windows by Claude account, the accounts of your other devices included.
- Labs → Show plan limits as suns on the map: one sun per Claude account that dims as its plan is used, with the week as a ring around it; drag it anywhere, click it for Limits.

## [0.36.0] — 2026-10-20
### Added
- After an update, a WHAT'S NEW message on the map lists what changed, with all changes one click away.
- When another device updates this Mac, the map says so while it downloads and just before it restarts; if you start a session here meanwhile, it waits for you instead.
- Orbital runs on an Ubuntu server too: install the `orbital` package, join your group with `orbital join`, and its sessions keep running while your Mac sleeps.
- Settings → Devices shows each device's version and, when a newer one is out, an Update you can press for that device from here, now or when its sessions finish; this Mac's own update stays in Settings → Updates.
- Another device in your group can update this Mac: it downloads and restarts the same way Restart in Settings → Updates does, now or once the sessions running there finish.

## [0.35.0] — 2026-10-19
### Added
- Settings → Devices: under each other device in your group, what it may do on this Mac — read and drive sessions, start sessions, settings, upkeep of this Mac (Claude directories, errors, branch status) and the IDE. The first three are on as before; upkeep and IDE are new and off until you turn them on.
- A session's orbital tools reach the other devices in your group: `list_devices`, and `machine` on `orbital_read`, `orbital_act` and `spawn_session` to run there or start a session there. A refusal says which device to turn what on.
### Fixed
- A window left on a session of another Mac in your group opens again when that Mac is offline, instead of showing only `{"error":"member_offline"}`, also after a restart.

## [0.34.2] — 2026-10-19
### Changed
- Orbital's built-in session tips are shorter, and sessions are told they run in Orbital rather than a terminal.
### Fixed
- A session that only finishes its turn is no longer announced as needing your input: the notification says Done, and nothing is sent when the session carries on by itself a moment later, as it does under a harness or when a background agent reports back.
- The Needs input setting now says that it also covers a finished turn.

## [0.34.1] — 2026-10-19
### Changed
- After you choose Restart when sessions finish, the update message leaves the map; Settings → Updates shows the waiting restart and lets you cancel it.

## [0.34.0] — 2026-10-17
### Added
- Settings → Mobile is now Settings → Devices: pair another desktop by code and see every device in your group. The device that started the group is its primary: only it adds and removes devices or dissolves the group; the others can leave.
- The sessions of your other devices show on the map and in the sidebar, with a chip per device to show or hide each; open one and drive it as if it ran here.
- New session can start a session on another device, with that device's recent projects and a browser for its folders.
- A device that is offline keeps its sessions on the map, dimmed and still, with what it last sent still readable.

## [0.33.1] — 2026-10-17
### Fixed
- Sessions that follow a harness are named after your first message (until then, after the harness) instead of all starting "This session follows the Orbital harness…". Sessions named that way before are renamed too.

## [0.33.0] — 2026-10-16
### Added
- A session can now list your other sessions and archive the finished ones when you ask it to tidy up — the same as pressing End. It leaves alone, unless told otherwise, sessions that are working, waiting for you or pinned.
- A session can now do almost anything you can do in Orbital when you ask it to: start, rename, tag and end sessions, answer their questions, run harnesses, manage tags, rules, MCP servers and settings. Anything that changes Orbital asks for your permission first, like any other tool.
- Images over 5 MB and iPhone photos (HEIC) go to a session as images: Orbital brings them down to the size Claude takes before they are sent.
- Your phone loads a session's images faster: the Mac sends it small thumbnails, and the full image only when you open one.

## [0.32.1] — 2026-10-15
### Added
- Settings has a new Labs section with features you can try, each off until you turn it on. Harness and Terminal now live there.
- Settings → Shortcuts lists the shortcuts of Labs features even while they are off, marked as off, so you can find them.

## [0.32.0] — 2026-10-15
### Added
- A session's Media also shows the images and PDFs its subagents produced, and images the agent saved to disk without mentioning them.
- Media tiles show the whole image instead of a cropped square, with the file's name or where it came from underneath.
### Changed
- A Sources filter replaces Hide tool images: choose which kinds of images Media shows — yours, tools', named in a reply, saved by the agent, subagents' — and the button says when something is hidden.

## [0.30.0] — 2026-10-15
### Changed
- While you are at the Mac — unlocked, and typing or moving the mouse in any app — your paired phone stays quiet about sessions.

## [0.29.4] — 2026-10-15
### Added
- Filter by multiple tags at once: plain click selects only that tag, ⌘-click adds or removes it from the selection.

## [0.29.3] — 2026-10-15
### Changed
- Menus, dropdown lists, the media preview and the mode and model pickers slide open from their button more visibly.
- The media gallery slides down over the transcript when it opens and back up when it closes.

## [0.29.2] — 2026-10-15
### Changed
- Markdown and code highlighting run on newer versions of their libraries; nothing should look different.

## [0.29.1] — 2026-10-15
### Changed
- Menus, dropdown lists, the media preview and the mode and model pickers now ease open instead of appearing at once.

## [0.29.0] — 2026-10-12
### Added
- New session tells you, as you type, when the project folder doesn't exist, and offers to create it when you launch — instead of starting a session that fails with an unclear error.
### Changed
- The terminal's settings have their own Terminal section in Settings; Experimental keeps only the switch that turns it on.
- The terminal shows and hides with ⌘T instead of ⌃`, which is awkward on a Czech keyboard; a new terminal tab is ⌘⇧T. Changing a session's tag no longer has a shortcut.
- Settings → Shortcuts and the menu leave out the shortcuts of experimental features that are switched off.
### Fixed
- In the side panel, the terminal's tabs, ✕, + and hide buttons respond to clicks again.

## [0.28.0] — 2026-10-10
### Added
- An experimental terminal (Settings → Experimental): your own shell in a session's folder, as tabs in a dock under the map or in the side panel. ⌃` shows and hides it; shells keep running when you hide it or switch sessions, and nothing you run there is sent to the agent.
### Changed
- A session's context reading (such as 212k / 1M) now sits at the end of its bar, under the state, instead of at the end of the state line.

## [0.27.0] — 2026-10-09
### Changed
- Every short message now shows in one place, at the top of the map between the side panels: replies like "Paired", "Copied" or "Session ended · Undo" and errors appear there too, ahead of an update notice, which comes back when they end. Replies go by themselves after a few seconds; errors stay until you close them.

## [0.26.1] — 2026-10-09
### Fixed
- A new version is noticed soon after it is released — when the Mac wakes or you come back to Orbital — instead of after hours or only when you checked by hand.

## [0.26.0] — 2026-10-09
### Added
- Media: every image and PDF of a session in one place. A small grid icon next to the folder and branch shows the latest ones and opens a gallery (⌘⇧G); a full-size view pages through them with ← →, shows PDFs page by page, and jumps back to the message each one came from. Screenshots from tools are marked and can be hidden.
- When the agent names an image or a PDF in a reply, it shows as a thumbnail under the message, like an attachment; a file deleted since says so. PDF paths in replies open too.
### Fixed
- A file the agent named after changing into a subfolder of the project now opens instead of showing as not found.

## [0.25.1] — 2026-10-09
### Fixed
- `/compact` and other slash commands run again while a file is open in your editor; before, they reached Claude as an ordinary message.

## [0.25.0] — 2026-10-09
### Added
- Orbital now updates itself: a quiet notice on the map asks before downloading a new version (Settings › Updates can make it download by itself), then lets you restart now, when your sessions finish, or the next time you quit. Installing this version from the DMG is the last time you need to.

## [0.24.0] — 2026-10-08
### Changed
- The sidebar no longer shows a "recent ▾" sort control above History that did nothing; history is listed newest first, as before.
- Notifications start off on a new install, sound included. Once your first session is on the map, a quiet notice offers to turn on the two that matter most — a session needing your input and a session failing — and asks macOS then; it never comes back after you close it. Existing installs keep their notification settings.
- Settings → Notifications says when everything is off on purpose, and dims "Only when Orbital is in the background" until a notification above it is on.
- The Archipelago map theme moved to Settings → Experimental; Planets and Desk are the themes kept up to date. If you used Archipelago, the map shows Planets until you turn it back on there.
- Pairing a phone now asks you to type the code shown on the phone, so someone who saw your QR code cannot pair in your place; three wrong codes reject the request.
- Your Mac no longer gives the relay its name, and a phone's name reaches it encrypted; a phone that sends its name the old way shows as "Unknown phone". Orbital needs relay 0.4.0 or newer.
- A session that left a dev server or a watcher running shows as done once its work is finished, instead of working for as long as the server runs; the server stays listed with the session's background tasks, and Orbital no longer puts that session to sleep while it runs.
### Fixed
- The first launch on a Mac with a long Claude Code history no longer fails to start; Orbital opens right away and fills in older sessions' stats while you use it.
- A terminal session that asks for input right after it starts, or a session that asks just after Orbital reconnects to its server, now notifies instead of staying silent.
- Text typed into a Settings field just before closing the dialog is now saved instead of lost.
- New session asks before it starts the MCP servers a project's `.mcp.json` names, and asks again when one's command changes; a server you have not allowed does not start.
- When Orbital cannot start, it now says why and quits, instead of sitting in the menu bar with no window.
- Orbital's server now stops when the app crashes or is force-quit, and the next launch starts a fresh one instead of reusing the leftover, which may have been an older version.
- A paired phone now learns which version of Orbital it is connected to, instead of "dev".
- Pointing Orbital at a folder or a file that cannot be run as the Claude Code CLI now shows the CLI as not found right away, instead of failing when a session starts.
- Clicking a notification brings the map back also when its window was minimized or had closed.

## [0.23.0] — 2026-10-08
### Added
- Orbital can watch more than one Claude Code folder, such as a personal `~/.claude` and a work `~/.claude-work` with its own login. Add folders in Settings → General. Each session shows which folder it belongs to, and a new session runs under the folder you choose, with that folder's login, models and plan limits.
### Fixed
- When the Claude directory was set to a folder other than `~/.claude`, sessions Orbital started never appeared on the map. They now run under the folder you choose and show up.

## [0.22.0] — 2026-10-07
### Added
- The session header counts the other git worktrees its running subagents work in, and lists them with their tasks when you hover the count; a session on the main branch that only hands work out shows just that count.

### Fixed
- The session header shows the branch and folder a session works in now, also after it moved into a worktree, instead of the folder it was started in.
- A file the agent links to opens from the worktree it was working in, not from the main checkout.

## [0.21.2] — 2026-10-07
### Fixed
- The harness handle on the session panel's edge shows again when you reopen a session whose harness was already loaded; until now it could stay missing until the app was reloaded.

## [0.21.1] — 2026-10-07
### Changed
- In the sidebar, a working session shows a steady solid dot that no longer blinks and an idle one a hollow ring, so the collapsed sidebar shows at a glance which sessions are busy.

## [0.21.0] — 2026-10-07
### Added
- Settings → Mobile says when the relay is too old for this Mac, with both versions, and marks a paired phone whose app is too old to connect, instead of either just going quiet.

## [0.20.11] — 2026-10-06
### Fixed
- The phone shows your sessions also when one of them has run many subagents, and its list of ended sessions loads only when you open it.

## [0.20.10] — 2026-10-06
### Fixed
- The phone shows your sessions again when one of them has run many background commands; until now such a session made the whole list too large to reach the phone, which then stayed empty.

## [0.20.9] — 2026-10-06
### Fixed
- An answered multiple-choice question that also had your own text now shows every option you ticked next to that text, instead of only the text.

## [0.20.8] — 2026-10-06
### Fixed
- A message you send from your phone, or from another Orbital window, now shows up in the open transcript right away instead of only after a reload.

## [0.20.7] — 2026-10-06
### Changed
- A pinned session leaves the map once it has ended, like any other; it stays in the sidebar's Pinned section.

## [0.20.6] — 2026-10-05
### Changed
- Clear and start over now keeps the session's folder, tags, model and permission mode every time, so the "New session inherits" settings are gone.

### Added
- Your phone can now answer a harness step waiting for your OK, stop or resume a session waiting for its usage limit, and show the images and text files a session mentions.

## [0.20.5] — 2026-10-05
### Fixed
- A session started from Orbital whose background agent is still running now stays shown as working, also when Orbital has lost track of that agent, instead of asking for your input too early.

## [0.20.4] — 2026-10-04
### Added
- When you scroll up in a transcript, a quiet button takes you back to the latest message and says when something new has arrived below. Sending a message, or ⌘↓, also takes you back to the bottom.

## [0.20.3] — 2026-10-04
### Fixed
- A question's answer options now show their whole text instead of cutting off long descriptions or long paths.
- A session that another session starts on your request now lands under the same tag you gave the first one, instead of falling back to the default.

## [0.20.2] — 2026-10-04
### Changed
- Updated dependencies, including the Claude Agent SDK.

## [0.20.1] — 2026-10-04
### Added
- Opening Orbital in a browser tab without the access token shows a "not signed in" screen that says where to find the sign-in link, covers a token that has changed, and offers a Reload button.
- Sessions started by Orbital are told to stop the dev servers and watchers they started once the work is done, so a finished session no longer looks busy.

## [0.20.0] — 2026-10-03
### Added
- The file viewer and the image preview can open files outside the session's folder when the session itself named them, such as a screenshot an agent saved to a temporary folder.
### Changed
- In the Desk theme, live session cards show their tag colour and a WORKING or IDLE label.
### Security
- Orbital's local server accepts only requests that carry its access token. The desktop app signs in on its own, a browser tab signs in through the link the server prints, and requests from other websites are refused.

## [0.19.1] — 2026-10-03
### Changed
- The Desk theme is redrawn in Orbital's own look: tag colours appear only on tag elements, status labels match the rest of the app, a placeholder shows where a dragged mat will land, and mats can scroll.
### Fixed
- The planet preview and the sloth appear only in the Planets theme.

## [0.19.0] — 2026-10-03
### Added
- When a session started by Orbital hits your plan's usage limit, it waits for the limit to reset and then continues on its own. You can cancel or undo this per session, and messages you send while it waits are queued.
- A Limits group in Settings → Sessions turns automatic continuing on or off and sets the text sent when a session continues.
- A waiting session shows when its limit resets on the map, in its header and in the sidebar; the transcript notes when the wait started and when the limit reset.
- A Limits page, opened from the sidebar, shows how much of each usage window you have used, when each one resets, and which sessions are waiting.

## [0.18.8] — 2026-10-03
### Added
- A path to an image file in the transcript (in text, code or tool rows) can be clicked to open the image in the full-size preview.
### Changed
- The model's thinking appears in the transcript as ordinary text instead of a collapsed block.

## [0.18.7] — 2026-10-03
### Removed
- Orbital no longer renames sessions automatically, and the setting for it is gone. The rename button beside a session's title still names it from its contents, for terminal sessions too.

## [0.18.6] — 2026-10-03
### Fixed
- After Orbital restarts, the composer no longer marks Claude Code's built-in commands such as /compact as unknown.

## [0.18.5] — 2026-10-03
### Added
- Paired phones can do more than read: they can send messages with photos, answer questions and permission requests, and start new sessions on the Mac.
- Settings → Mobile has a relay secret field. It is sent to your relay and carried in the pairing QR code, and Orbital says so when the relay refuses it.
- The "Browse…" button in the New session dialog opens the Mac's own folder picker.
### Changed
- The harness is redesigned. It opens from a tab on the edge of the session panel or with ⌘⇧H, and a step waiting for your approval shows as NEEDS YOUR OK on the map and counts as needing your input.
- Harness messages Orbital sends on your behalf look different from your own in the transcript, and "Decide myself" stops a review that is still running and leaves the decision to you.
- Harness templates can be global or belong to one project, and can be saved as drafts, duplicated and moved.
- Harness step records are kept after you remove a harness or go back a step, and can be copied as Markdown or read in a full window. A harness can be carried into a new session when its session ends partway through.
- The harness reviewer uses the session's model unless the template names another one.
### Fixed
- When an answer to a question or a permission request fails to reach the session, the card can be answered again instead of staying stuck.

## [0.18.1] — 2026-10-02
### Added
- Orbital works with the Android app: a phone paired from Settings → Mobile can list your sessions and read their transcripts through the relay.

## [0.18.0] — 2026-10-02
### Added
- Two map themes beside Planets. Archipelago shows tags as islands, sessions as ships and subagents as rowboats. Desk lays sessions out as cards on one mat per tag, lets you answer simple decisions on the cards, and keeps history in a drawer.
- You can attach any kind of file to a message. Images are sent as images; other files are passed to the agent by their path, and a file dropped onto the desktop app keeps its original path.

## [0.17.2] — 2026-10-02
### Changed
- Orbital no longer comes with a default relay. To use phone access, enter the address of your own relay under Settings → Mobile → Advanced.

## [0.17.1] — 2026-10-01
### Added
- A Settings → Mobile section for pairing a phone: a switch to turn phone access on, the relay connection status with a "Try again" button, the Mac's name, a pairing code with a QR code, and a list of paired phones you can remove.
- When a phone asks to pair, a dialog shows a short code to compare with the one on the phone before you confirm.

## [0.17.0] — 2026-10-01
### Added
- Groundwork for using Orbital from a phone: the Mac can connect to an end-to-end encrypted relay that sees only encrypted traffic, and pair phones through it. There is no screen for it yet.

## [0.16.1] — 2026-10-01
### Added
- Session harness (experimental): attach a checklist template to a session and it works through the steps one by one, with progress in a Harness panel and a header chip. Templates are edited in Settings and can be drafted from a description or from an existing session, and an optional mode lets a read-only reviewer approve steps for you.
- MCP servers that need authentication get a Log in action in the /mcp dialog; Orbital opens the login page in your browser and reconnects the server when you come back.
### Changed
- Orbital's built-in session instructions tell Claude to put the context you need into the same message when it asks you a question.
### Fixed
- In a question that allows several answers, text typed into "Other…" is sent together with the options you ticked.
- Shutting Orbital down while a session's harness work is still finishing no longer causes an error.

## [0.16.0] — 2026-10-01
### Added
- Typing /mcp in the composer opens a dialog for the running session's MCP servers, with each server's status, origin, tool count and error. You can reconnect a failed server, switch a server on or off for the project, and add, edit or remove your own servers.

## [0.15.0] — 2026-10-01
### Added
- Settings → Sessions → Instructions: turn on Orbital's tips for sessions and add your own text, sent to every session Orbital starts.
### Fixed
- The tips list in Settings starts collapsed every time you open Settings.

## [0.14.0] — 2026-09-30
### Added
- A running session can start new, independent sessions of its own, and Orbital remembers which session started them.
### Changed
- A successful file edit's tool row shows only the diff, without the "updated successfully" result; failed edits still show the error.

## [0.13.2] — 2026-09-30
### Added
- The detail header shows the branch's pull request (click to open it) and its added and removed line counts next to the branch name; both can be turned off in Settings → Appearance.
- Work-time statistics count the time a session spends waiting for you separately from tool time.
### Fixed
- After switching branches, the header no longer shows the previous branch's pull request or parent branch.
- The waiting count wraps between its parts instead of breaking in the middle.

## [0.13.1] — 2026-09-30
### Added
- An inline code span that holds only a file path (optionally with a line number) can be clicked to open the file viewer.

## [0.13.0] — 2026-09-30
### Added
- A session's permission mode can be switched from its header while it runs, taking effect right away.
### Changed
- The experimental walkthrough is narrated by a separate reader outside the session, so it works on running, ended and terminal sessions and no longer adds turns to the session. Settings → Experimental gains a narration model picker and a commentary switch.
### Removed
- Asking questions from a walkthrough step.

## [0.12.6] — 2026-09-30
### Added
- A skill viewer: click a slash command in the composer to read the skill or command file behind it.
- The rewind button has a tooltip.
### Changed
- With a planet selected, the New session dialog starts in that session's folder and with its tag, so the new planet appears next to it.
### Fixed
- A session stopped by Stop or by a rewind is no longer shown as failed.

## [0.12.5] — 2026-09-30
### Added
- Rewind: use the rewind button or /rewind to pick an earlier message and continue the conversation from there. The rows that would be removed are previewed before you confirm, and Orbital tells you if the CLI refuses the rewind.
### Changed
- Transcripts show only the conversation's current branch, so turns removed by a rewind and leftovers from an interrupted tool call no longer appear; statistics are recalculated to match.
- Clicking a planet closes any open subagent or background task panel, so you get back to the parent session.

## [0.12.4] — 2026-09-29
### Changed
- The walkthrough is hidden behind an Experimental switch in Settings (⌘⇧. reveals it) and is off by default.

## [0.12.3] — 2026-09-29
### Changed
- The composer formats markdown as you type (lists, emphasis, code, headings, quotes) and still sends markdown. Slash commands show a hint for their arguments.

## [0.12.2] — 2026-09-29
### Added
- Background tasks: shells, monitors, workflows and MCP tasks a session starts show as a chip and a list, where you can read each task's output and stop it. Subagents can be stopped the same way, and a session with background work still running counts as working.
### Fixed
- Code blocks wrap their lines, and the copy button no longer covers the text.
- Moon orbits are spaced evenly and scale with the planet's size.
- The main window no longer has a highlight along its top edge.
- The task list's keyboard hint stays on one line.

## [0.12.1] — 2026-09-29
### Added
- When no text is selected, the prompt tells Claude which file you have open in your IDE (the path only), as the CLI does. The note does not appear in your message or in the session title.
### Changed
- Switching the model asks you to confirm first and explains what the switch means for context and token use.
- In a narrow composer, the Stop and Send buttons show only their icons instead of wrapping.

## [0.12.0] — 2026-09-28
### Changed
- State pills sit diagonally off the planet so they clear its rings, and planet labels stay readable at the zoom levels you use with the detail panel open.
### Fixed
- A failed compaction is no longer reported as a failed session, and its badge replaces the DONE pill.

## [0.11.3] — 2026-09-28
### Added
- Compaction tracking: a planet shows when its session is compacting, and a failed compaction gets its own badge that survives restarts. /compact covers both manual and automatic compaction.

## [0.11.2] — 2026-09-28
### Changed
- The context gauge uses fixed green, amber and red instead of the session's colour.
- Panels and windows share one style of highlight along their top edge, which dims when the window is in the background.
### Fixed
- The text cursor in text fields lines up correctly.

## [0.11.1] — 2026-09-25
### Added
- Windows open where you left them: the main window remembers its position, size and the page you were on, and detached windows reopen at the position and size you last gave one.

## [0.11.0] — 2026-09-24
- Internal changes only.

## [0.10.1] — 2026-09-24
### Added
- A subagent's answer appears in its panel while it is being written.
### Changed
- The map stays responsive when many sessions update at once, because only the planets that changed are redrawn.
- Long tool and subagent durations are shown in hours and minutes.
### Fixed
- A question asked from inside a subagent is refused and Claude is pointed to the parent session, instead of the question showing up on the parent.
- A finished subagent no longer goes back to RUNNING when its session updates.
- Coming back to a session no longer shows replies from the time you were away twice, or an old page of history in the wrong place.
- Side panels adjust their width when the window is resized.
- Pop-up menus stay inside their panel.
- The model change divider sits above the thinking block that starts a turn.
- A duration just below a unit boundary rolls over to the next unit.

## [0.10.0] — 2026-09-24
### Added
- Claude's answers stream into the transcript as they are written, instead of appearing only when each block is finished.
### Fixed
- Going back to a session that replied while you were looking at another one shows the reply without a reload.

## [0.9.0] — 2026-09-24
### Added
- The detail panel header has a subagent list that shows every agent the session launched, running or finished, and opens any of them.
- A detached session window too narrow for the session and a subagent side by side switches to showing the subagent alone.
### Changed
- Finished subagents leave the map on their own, so moons no longer need to be dismissed by hand.
### Fixed
- The detached window sizes itself correctly for the subagent panel when the page is zoomed.
- Menus keep focus on the right row when rows move, and mark the selected row clearly.
- A hidden detail panel no longer reacts to keyboard shortcuts.

## [0.8.3] — 2026-09-24
### Added
- The black hole on the map is now a trash: drop a planet on it to end the session, with an undo notice if you change your mind.
- Ended sessions can be reopened, and sending a message to an ended session reopens it.
- A setting under Appearance hides the trash from the map.
### Changed
- Sessions end only when you end them. An idle session is put to sleep and stays on the map until you end it.
- Ended sessions that are not pinned fade off the map.
- After a restart, Orbital no longer resumes sessions on its own; sessions cut off mid-turn are marked as interrupted.
### Removed
- Session lineage (the chain of cleared sessions) and its settings.
- The settings that ended idle sessions and released ended sessions from the map after a delay.
- Dismissing sessions from the map.

## [0.8.2] — 2026-09-24
### Added
- Tooltips show the keyboard shortcut for their control.
### Changed
- The app is signed and notarized by Apple, so macOS permissions you grant survive updates.
### Fixed
- Only one tag can be the default tag.

## [0.8.1] — 2026-09-24
### Fixed
- When a session starts, resumes or ends, its live transcript no longer shows duplicate messages or misses any.
- Groups of planets on the map settle faster and more compactly, and stay steady while you zoom.
- Planets no longer settle on top of the black hole's label, and selecting a planet no longer moves its neighbours.

## [0.8.0] — 2026-09-24
### Added
- A full set of ⌘ keyboard shortcuts for sessions and navigation: next session, next session that needs input, interrupt, clear, end, pin, tag, change model, detach, settings, stats and more.
- The application menu and a new Settings → Shortcuts section list every shortcut.
### Fixed
- Number keys pick an answer to a question on any keyboard layout, and no longer do so while a modifier key is held.
- The window buttons return to their place every time the main window is shown.

## [0.7.1] — 2026-09-23
### Added
- The main window drops the grey macOS title bar, so the map runs to the top edge, and the window can be dragged from its top band.
- The stats and walkthrough pages share one header bar; Esc goes back to the map and ⌘1 opens the map.
- ⌘1, and opening a walkthrough, from a detached window act in the main window.
- When the session's path runs out of room, the header buttons fold into a ⋯ menu.
### Changed
- The detail panel header no longer lists every subagent as a chip; the moons and the subagent panel show them instead.
- Planets keep a clear gap between their labels and state pills at every zoom level.
### Fixed
- Skill contents, image notes and other messages the CLI inserts on its own no longer show up as your messages or become session titles; existing titles are fixed too.
- A selected planet's label no longer overlaps the selection brackets.
- The badge for a detached session no longer covers the planet's state pill.

## [0.7.0] — 2026-09-23
### Added
- End session in the detail panel header, after a confirmation, for sessions started in Orbital.
### Changed
- The detail panel's close button is a collapse chevron, and Clear has an eraser icon. The Clear dialog no longer offers "Clear only".
- The session's status and its context gauge sit on one row in the header, and terminal sessions are marked TERMINAL there.
### Fixed
- A running sequence of tool calls keeps showing its latest call, so the transcript no longer jumps with every call.

## [0.6.1] — 2026-09-23
### Added
- A detached session window can show the subagent panel, and the window grows to fit it.
- Searching dims the planets that do not match instead of hiding them.
### Changed
- Older transcript history loads as you scroll up, replacing the "Load older" button.
- A planet whose turn has simply finished no longer pulses as if it were waiting for you.
### Fixed
- A new session's first prompt appears in its transcript.
- Loading older history no longer adds a second copy of the latest messages.
- The New session button sits centred in the visible part of the map, even when panels are open.
- Neighbouring planets no longer overlap each other's labels.

## [0.6.0] — 2026-09-23
### Added
- Walkthrough: a guided, step-by-step reading of what a session changed, with questions about each step and narration.
- A session can be detached into its own window.
- Subagent panel: click a moon, or "OPEN →" on an agent in the transcript, to watch that subagent's transcript live, read-only.
- Claude's thinking appears in its own collapsed block instead of as ordinary text.
- Tool calls show how long they took.
### Changed
- Finished subagents stay on the map as moons until you dismiss them.

## [0.5.1] — 2026-09-23
### Added
- IDE bridge: when your IDE has the workspace open, the session sees your current selection and can attach it to a prompt.
- The @ file picker lists the files open in your IDE.
- Files can be opened in your IDE, and proposed edits can be approved from the IDE's diff view.
- Syntax highlighting in file diffs, and an option to show edit diffs already expanded as a short preview.
- A setting for how a guarded approval is confirmed: press and hold, or press twice.
### Fixed
- Permission cards and command notices match the design.

## [0.5.0] — 2026-09-23
### Added
- Sessions started in Orbital can ask for tool permissions, which you approve or decline in the transcript.
- Plan mode: approve or reject the plan from the transcript.
- The output of slash commands the CLI answers itself, such as /context or /usage, appears as notice rows in the transcript.
- File edits in the transcript are shown as diffs.

## [0.4.2] — 2026-09-23
### Added
- When choosing a model, an "Other" option takes any model ID and checks that it is valid.

## [0.4.1] — 2026-09-23
### Added
- The detail panel shows the session's live git branch and whether it is working in a worktree.
- The slash-command popup finds a command by any part of its name, including plugin commands, and opens wherever a word starts with / in the prompt.

## [0.4.0] — 2026-09-22
### Added
- Background mode: closing the window keeps Orbital running in the menu bar, and quitting asks first if sessions are still working.
- The stats page can be opened from the sidebar footer.
- A setting to show session stats in the detail header as a bar or as a button.
### Changed
- The session stats strip and the context gauge in the header line up at the same width.
- Selected options in segmented controls are a soft tint instead of a solid fill.
### Fixed
- After a lost connection, Orbital reconnects and catches up on session state and transcripts on its own.

## [0.3.0] — 2026-09-22
### Added
- Session stats: time, tokens and cost for each session, subagents included, and a stats dashboard with daily charts, a tool leaderboard and findings such as cache waste or error loops.
- A per-session stats page with a turn-by-turn timeline.
- A stats row in the detail panel that opens a quick stats dialog.

## [0.2.0] — 2026-09-22
### Added
- A "Delete sessions older than" setting in a new General settings section; pinned and active sessions are kept.
- After a restart, Orbital picks up sessions that were cut off.
- A setting to override which Claude Code executable Orbital uses.
- A new app icon.
- A session waiting only on its subagents reads WAITING FOR AGENT.
### Changed
- The map zooms further in and out, and Fit view frames the sessions in the space left between open panels.
- Tag path rules use regular expressions, with ~ for your home folder, and invalid patterns are flagged.
- The detail panel no longer shows the input/output/cache token grid.
- The app download is smaller.
### Fixed
- Links in a transcript open in your browser instead of replacing Orbital.
- The model list loads in the packaged app.
- Resumed terminal sessions show their context gauge again.
- The NEEDS INPUT pill no longer fades in on a planet that has already settled.

## [0.1.0] — 2026-09-21
### Added
- First release of Orbital for Mac: a space map of all your Claude Code sessions, where each session is a planet and its subagents are moons, so you can see at a glance what is working, what is waiting for you and what has ended.
- Sessions started in a terminal appear on the map automatically and update live. They are read-only and marked as such, and the sidebar can filter between all sessions, sessions run in Orbital and read-only ones.
- Start a new Claude Code session from the app: choose the working folder (recent folders are offered), the permission mode, the model and tags.
- A detail panel for each session with the full transcript, including tool calls and subagents, a message box for continuing the conversation, an editable title, tags and token usage.
- Pick up an ended session where it left off, stop a turn while it runs, or clear a session and optionally start a fresh one that carries over its context.
- Answer an agent's multiple-choice questions on an interactive card, including questions that allow several answers or an answer of your own.
- Choose the model when you start a session or switch it partway through; Orbital remembers each project's last model and lets you set a default.
- A ring around each planet shows how full the session's context window is.
- Sessions group into clusters by tag. Ended sessions drift into a black hole after a configurable delay, and you can drag a planet into it yourself, with an undo.
- Pin a session to keep it on the map and at the top of the sidebar however long it has been inactive.
- Tags with their own colours, and auto-tag rules that match a session's folder and tag new sessions for you, in an order you set by drag and drop.
- Optional automatic titles that rename an Orbital session as its subject changes; off by default, and a title you type yourself is never overwritten.
- A sidebar of active, pinned and past sessions with filters and paged history, which can collapse into a slim rail.
- Map navigation: pan, pinch, zoom toward the cursor, zoom buttons, and a click on empty space to deselect.
- Settings for the default permission mode and folder, how long an idle session waits before it ends, confirmation before clearing, and hiding ended sessions from the map.
- Native Mac notifications when a session you are not looking at needs your input or finishes; clicking one opens that session.
- Errors collected in one log with quiet toasts, and panels that keep the rest of the app working if one of them fails.
- Packaged as an unsigned Mac app for Apple Silicon. It runs its own local server, finds the Claude Code CLI installed on your Mac (or asks you where it is), and bills sessions to your Claude subscription the same way the CLI does.
