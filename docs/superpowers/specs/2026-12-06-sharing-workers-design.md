---
id: 2026-12-06-sharing-workers-design
title: Sharing a worker with other people — a guest link to the host, as watcher or editor
status: draft
type: spec
domain: remote
related:
  - 2026-12-06-workers-design
  - people-share-workers-through-a-guest-link
  - device-group
  - device-federation
  - 2026-10-19-member-grants-design
tags:
  - workers
  - remote
  - security
---
# Sharing workers with other people

ADR: [[people-share-workers-through-a-guest-link]]. Part 2 of 2; builds on
[[2026-12-06-workers-design]] (its § 12 lists what this part relies on).

## Why

A worker often serves a team, not one person. The worker that triages
Ergaila feedback runs on a VPS, and both the user and a colleague who also
uses Orbital want to follow it: read the journal, get its reports, and in
some cases change its instructions. Today nothing in Orbital crosses from
one person to another: a device group is one person's devices, it shares
settings and every session, and a device belongs to one group.

## Goals

1. The owner of a worker shares it with a person, as **watcher** or
   **editor**.
2. That person sees the shared worker in their own Workers list, on every
   device of their own group, the phone included, and gets its reports as
   notifications.
3. They see nothing else of the owner's: no sessions but the shared
   workers' runs, no settings, no devices, no other workers.
4. The owner can take a share back at any time; the guest can leave.

## Non-goals

- Sharing sessions, the map, or anything other than workers.
- A person joining another person's group.
- Accounts, logins or a directory of people. A person is whoever redeemed
  an invitation.
- A guest running the worker on their own machine (a copy of the recipe).

## Anti-goals

- **A guest who can reach more than the shared worker.** Every route a
  guest calls is checked against the worker it names.
- **The owner's group changing.** Taking a guest in never touches the
  roster, the shared settings or the federation of either group.

## Scope

- **Who it is for:** small teams where more than one person uses Orbital
  and a worker serves all of them.
- **Where it lives:** part of the Workers Labs switch; a Share action on a
  worker, and an Invitations entry in Settings → Devices.
- **What someone notices after updating:** nothing; sharing begins with an
  invitation.
- **What can be set:** per worker, who it is shared with and in which role.

## 1. Words

- **Host** — the worker's home device (part 1 § 1). For a team worker,
  typically a headless server.
- **Owner** — the person whose group the host is in.
- **Guest** — another person's device that holds a **guest link** to the
  host.
- **Gateway** — the guest device that holds the link and passes the shared
  workers on to the rest of the guest's group.

## 2. The guest link

A guest link is a relayed, end-to-end encrypted channel between the host
and one device of another person, of the same kind as the channels between
group members (`docs/domains/device-channel.md`), with three differences:

- It makes no one a member. Neither side sends or takes a roster, a
  roster digest, shared settings or the `sessions` topic over it.
- What the guest may call is a separate, literal **guest allowlist**
  (§ 4), not the members' allowlist and not member grants.
- It is stored apart from paired devices: table `guest_links` on both
  sides (`id`, the other device's public key and id, the relay URL, the
  person's name, `role` per worker on the host side, `created_at`).

**Invitation.** On the host, from a worker's Share action (on the host
itself or through federation from the owner's Mac): the owner picks the
role and gets an invitation code, valid for 15 minutes, that carries the
host's relay URL and a one-time secret. The guest enters it on their Mac or
headless server (Settings → Devices → Accept an invitation), and types the
name the owner will see. Both sides show six confirmation characters, as in
pairing (`shared/src/remote/ceremony.ts`), and the owner confirms. After
that, sharing another worker with the same person needs no new code: the
owner picks the person from the guest links the host already has.

**Relay.** The guest connects to the host's relay for this link. When the
guest's own relay is a different one, the guest device keeps a second
relay connection for its guest links. (Builder: check that the relay
accepts a device that is registered on another relay; § Open questions.)

**Phones.** A phone cannot accept an invitation; it reaches shared workers
through its group's gateway (§ 5). A phone that has never been paired with
a Mac has no gateway and no shared workers.

## 3. Roles

| | watcher | editor |
|---|---|---|
| see the worker, its state and journal | ✓ | ✓ |
| read run transcripts | ✓ | ✓ |
| get its reports as notifications | ✓ | ✓ |
| Run now, Pause, Resume | | ✓ |
| edit instructions, schedule, memory, notify | | ✓ |
| change `cwd`, `claude_dir_id`, `worktree` | | |
| delete, share, change roles | | |

**What editor means.** A worker runs with `bypassPermissions` on the host,
with the host's credentials and the owner's Claude login. Whoever can
change its instructions can make the host do anything those allow. The
Share dialog says this in one line next to the editor role. Fields that
point a worker at another place on the host (`cwd`, Claude directory,
worktree) stay the owner's.

**Billing.** Runs are billed to the Claude login of the host, not the
guest's. The Share dialog says this too. (Owner: a personal subscription is
meant for one person; for a team worker the host is better logged in with
a team or an API account. Orbital does not check.)

## 4. The guest allowlist

A literal list in `server/src/remote/guestAllowlist.ts`, each route with
the role it needs; every route that names a worker or a run is checked
against the guest's role on *that* worker, and a run session's routes
against `sessions.worker_id` (part 1 § 4):

- `GET /api/workers` — only the workers shared with this guest.
- `GET /api/workers/:id`, `GET /api/workers/:id/runs` — watcher.
- `GET` on a run session's messages and media — watcher, only for a session
  whose `worker_id` is shared with this guest.
- `POST /api/workers/:id/run|pause|resume` — editor.
- `PATCH /api/workers/:id` — editor, and only the editor fields of § 3; any
  other field is refused with `403 not_allowed_field`.

Topic: `workers`, filtered on the host to frames of shared workers.
Requests from a guest link carry the guest's id the way member requests
carry `DEVICE_HEADER`, under a separate header so no member check can be
satisfied by a guest.

## 5. On the guest's side

The gateway republishes the shared workers into its own hub, stamped with
the host as `machine` and the owner's name as `sharedBy`, so they show in
the Workers list of every device of the guest's group: the Mac, the
phone, a headless server. Requests from those devices about a shared worker
go to the gateway, which forwards them over the guest link; this is the
one place where a request travels two hops, and it is allowed only for the
guest allowlist routes.

If the gateway is asleep, the rest of the guest's group shows the shared
workers as unreachable, the same as a member that is offline. A guest may
accept invitations on more than one of their devices; each link is its own,
and the guest's devices show a shared worker once (by worker id).

**Notifications.** The gateway receives `worker_report` events of shared
workers and treats them as its own: the desktop notifier and the
`DeviceWatcher` of each paired phone notify under the guest's own
`notify_worker_reports`. The owner's settings play no part.

## 6. Taking it back

- The owner removes a person from a worker (role none) or removes the
  guest link altogether, in the Share dialog or in Settings → Devices →
  Guests. The host stops serving at once and drops the link.
- The guest leaves a shared worker or the whole link from their side.
- Deleting a worker ends every share of it.

## 7. Phone

The phone of the guest sees shared workers through its gateway, with the
watcher or editor actions of part 1 § 11; the phone of the owner sees the
Share list read-only. Accepting an invitation and sharing a worker stay on
the Mac or headless server: both are rare, need the confirmation
characters, and a phone has no guest link of its own. Gated in
`MAC_FEATURES` as `sharedWorkers`.

## Approaches considered

- **The guest joins the owner's group with grants limited to workers.**
  Cheapest, but a group is one person: the guest's devices would join the
  owner's roster and share the owner's settings, and every grant would
  have to stay off by hand. Ruled out (ADR).
- **A team group beside the personal one** (open, see Open questions). A
  device is in its owner's personal group and in any number of team
  groups; a team group shares only team things (workers, later the team
  host's sessions), never settings or personal sessions. The team owns
  the VPS instead of one person lending it, a new person joins once and
  sees every team host, and the roster, primary and signed membership
  already exist. The cost: the whole remote layer assumes one membership
  per device (group tables, federation, shared settings, grants, phone
  linking), the membership model is where the security reviews found
  the most, and each group lives on one relay.
- **Report outside Orbital (Slack, mail).** No shared editing and no
  journal in Orbital; still possible from a worker's own instructions.
- **A guest link per worker.** One link per person and host, with roles
  per worker, is fewer codes for the same control.

## Open questions

- **Guest link or team group.** For two people, one VPS and workers only,
  the guest link is much less work. If the team VPS is meant to become a
  shared workplace (ordinary sessions too, more people, more hosts), a
  team group is the right model and the guest link a dead end. Decide
  before building this part.

- Whether the relay accepts a connection from a device registered on
  another relay, or whether the guest must register on the host's relay
  first (`relay/`). The relay pairs devices by mutual signed halves
  (`relay/src/pairing.ts`); if a guest link needs a new pairing path there,
  part 2 ships a relay version too.
- Whether the host's primary must approve a guest link of a headless host
  (the guest never joins the group, so the roster's rules do not apply;
  my proposal is no).

## Left to the builder

- The look of the Share dialog, the guest rows and the shared marker.
- Code length and alphabet, as long as it reuses the pairing code's.
