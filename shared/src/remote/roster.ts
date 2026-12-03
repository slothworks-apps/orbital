/**
 * The group's roster (ADR the-group-has-one-primary-device): one document
 * the group's primary signs — the group's id, which is the primary's own, a
 * version that only grows, and every member with the kind its pairing
 * proved. Beside it travel each member's description (name, os, links),
 * signed by the device itself or, for a device that never describes itself,
 * by the primary; and the notices of members that left, each signed by the
 * device that left. Nothing is merged: a member takes a document only when
 * its own group's primary signed it and its version is higher than the one
 * it holds. No I/O: the server stores it, the channel carries it.
 */
import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { randomBytes } from '@noble/ciphers/utils.js';
import { deviceId, publicKeyOf, sign, signatureOf, toBase64Url, verify, type Identity } from './keys.js';
import { PAIR_NAME_MAX_CHARS, PAIR_PLATFORM_MAX_CHARS } from './relayApi.js';

/**
 * The most members a roster names, the primary included, and so the most
 * descriptions and left notices beside it: a whole roster, every field at
 * its longest and every character escaped, fits one channel frame.
 */
export const ROSTER_MAX_ENTRIES = 128;

/** The highest version a roster or a left notice carries: the primary signs none past it. */
export const ROSTER_MAX_VERSION = 2 ** 31;

/**
 * The most times a group's primary role is handed on (`handOverRoster`):
 * every later document carries the whole chain from the founder, so it is
 * bounded; past it the group is founded again.
 */
export const ROSTER_MAX_HANDOVERS = 16;

/**
 * The longest `kind` and `os` the roster carries: what a pairing cuts a
 * platform to, and a hello its `kind` and `os` (`HELLO_KIND_MAX_CHARS`). A
 * name is bound by `PAIR_NAME_MAX_CHARS`, as a pairing and a hello cut it.
 * One field past a bound refuses the whole roster, so every writer cuts first.
 */
export const ROSTER_KIND_MAX_CHARS = PAIR_PLATFORM_MAX_CHARS;

/** An Ed25519 signature in base64url is 86 characters; anything else fails the check. */
const SignatureSchema = z.string().max(86);
/** A device id is 43 characters (`publicKeyOf`); anything else fails the check. */
const IdSchema = z.string().max(43);
/** A time in epoch ms. */
const TimeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const VersionSchema = z.number().int().min(1).max(ROSTER_MAX_VERSION);
/** A founding id: 16 random bytes in base64url, 22 characters. */
const FoundingSchema = z.string().max(22);
const FOUNDING_BYTES = 16;

/**
 * A member as the primary names it: `kind` is what its pairing proved,
 * never what it later says; `addedVersion` the version at which the primary
 * added it, which a left notice is weighed against.
 */
export const RosterMemberSchema = z.object({
  id: IdSchema,
  kind: z.string().max(ROSTER_KIND_MAX_CHARS),
  addedAt: TimeSchema,
  addedVersion: VersionSchema,
});
export type RosterMember = z.infer<typeof RosterMemberSchema>;

/**
 * One hand-over of the primary role (ADR the-primary-role-is-handed-on-in-a-signed-chain):
 * from the version `version` on, `to` is the group's primary. Signed by the
 * primary it replaces (`handoverBytes`), so a member that never saw the
 * document that made it can still check it.
 */
export const HandoverSchema = z.object({
  to: IdSchema,
  version: VersionSchema,
  sig: SignatureSchema,
});
export type Handover = z.infer<typeof HandoverSchema>;

/**
 * The document the primary signs (`rosterBytes`); `group` is the id of the
 * device that founded it, `founding` the random id it chose then: together
 * they name the group, so nothing from an earlier group of the same founder
 * holds in a later one. The founder is the primary until `handovers` names
 * another (`primaryOf`).
 */
export const RosterDocSchema = z.object({
  group: IdSchema,
  founding: FoundingSchema,
  version: VersionSchema,
  /** Sorted by id, each once, the primary among them. */
  members: z.array(RosterMemberSchema).max(ROSTER_MAX_ENTRIES),
  /** The primary left: this version names it alone, and every member becomes alone. */
  dissolved: z.literal(true).optional(),
  /** Every hand-over of the primary role since the founding, oldest first; absent while there was none. */
  handovers: z.array(HandoverSchema).min(1).max(ROSTER_MAX_HANDOVERS).optional(),
  sig: SignatureSchema,
});
export type RosterDoc = z.infer<typeof RosterDocSchema>;

/** What a device says about itself, signed by `by`: the device itself, or one of its group's primaries (`primariesOf`). */
export const DescriptionSchema = z.object({
  id: IdSchema,
  name: z.string().max(PAIR_NAME_MAX_CHARS),
  os: z.string().max(ROSTER_KIND_MAX_CHARS),
  /** The device links with other members: its hello named the `group` capability. */
  links: z.boolean(),
  describedAt: TimeSchema,
  by: IdSchema,
  sig: SignatureSchema,
});
export type Description = z.infer<typeof DescriptionSchema>;

/** A member's word that it left the group `group`/`founding` while it held `version`, signed by the member itself. */
export const LeftNoticeSchema = z.object({
  id: IdSchema,
  group: IdSchema,
  founding: FoundingSchema,
  version: VersionSchema,
  at: TimeSchema,
  sig: SignatureSchema,
});
export type LeftNotice = z.infer<typeof LeftNoticeSchema>;

/** Everything a device keeps of its group, and what a `roster` message carries. */
export const RosterStateSchema = z.object({
  /** Null while this device is alone. */
  roster: RosterDocSchema.nullable(),
  descriptions: z.array(DescriptionSchema).max(ROSTER_MAX_ENTRIES),
  left: z.array(LeftNoticeSchema).max(ROSTER_MAX_ENTRIES),
});
export type RosterState = z.infer<typeof RosterStateSchema>;

/** What a device alone holds. */
export const EMPTY_ROSTER: RosterState = Object.freeze({ roster: null, descriptions: [], left: [] });

/** What a description says. */
export type RosterAbout = Pick<Description, 'name' | 'os' | 'links'>;

/** A member as the status and the host read it: the document's word and its best description, together. */
export type MemberView = RosterMember & RosterAbout & {
  /** This member is the group's primary. */
  primary: boolean;
};

const encoder = new TextEncoder();

/**
 * The bytes the primary signs: a fixed-order array, domain-separated by its
 * tag. A document with no hand-over reads as it did before hand-overs, so
 * every signature made then still holds.
 */
export function rosterBytes(doc: Omit<RosterDoc, 'sig'>): Uint8Array {
  const parts: unknown[] = [
    doc.group, doc.founding, doc.version, doc.members.map((m) => [m.id, m.kind, m.addedAt, m.addedVersion]), doc.dissolved === true,
  ];
  if (!doc.handovers?.length) return encoder.encode(JSON.stringify(['orbital-roster-v5', ...parts]));
  return encoder.encode(JSON.stringify(['orbital-roster-v6', ...parts, doc.handovers.map((h) => [h.to, h.version, h.sig])]));
}

/** The bytes a primary signs to hand its role to `to` from `version` on. */
export function handoverBytes(group: string, founding: string, h: Omit<Handover, 'sig'>): Uint8Array {
  return encoder.encode(JSON.stringify(['orbital-handover-v1', group, founding, h.to, h.version]));
}

/**
 * Who signs the document at `version` of `doc`'s group: the founder, then
 * each device a hand-over before that version named. The document that
 * makes a hand-over is still signed by the primary it replaces.
 */
function signerAt(doc: Pick<RosterDoc, 'group' | 'handovers'>, version: number): string {
  let signer = doc.group;
  for (const h of doc.handovers ?? []) if (h.version < version) signer = h.to;
  return signer;
}

/** The group's primary now: the one that signs its next version, and alone adds and removes members. */
export function primaryOf(doc: Pick<RosterDoc, 'group' | 'handovers'>): string {
  const chain = doc.handovers ?? [];
  return chain.length === 0 ? doc.group : chain[chain.length - 1].to;
}

/** Every device that was the group's primary, the founder first: each may have described a device. */
export function primariesOf(doc: Pick<RosterDoc, 'group' | 'handovers'>): string[] {
  return [doc.group, ...(doc.handovers ?? []).map((h) => h.to)];
}

/** Whether `later`'s hand-overs begin with every one of `earlier`'s: the chain only grows. */
export function extendsChain(earlier: Pick<RosterDoc, 'handovers'>, later: Pick<RosterDoc, 'handovers'>): boolean {
  const a = earlier.handovers ?? [];
  const b = later.handovers ?? [];
  return a.length <= b.length && a.every((h, i) => h.to === b[i].to && h.version === b[i].version && h.sig === b[i].sig);
}

/** The bytes a description's signer signs. */
export function descriptionBytes(d: Omit<Description, 'sig'>): Uint8Array {
  return encoder.encode(JSON.stringify(['orbital-description-v2', d.id, d.name, d.os, d.links, d.describedAt, d.by]));
}

/** The bytes a leaving member signs. */
export function leftBytes(n: Omit<LeftNotice, 'sig'>): Uint8Array {
  return encoder.encode(JSON.stringify(['orbital-left-v2', n.id, n.group, n.founding, n.version, n.at]));
}

function signed(signer: Identity, bytes: Uint8Array): string {
  return toBase64Url(sign(signer.secretKey, bytes));
}

/** Good against the key `id` names, in its one canonical spelling (`signatureOf`). */
function checks(id: string, bytes: Uint8Array, signature: string): boolean {
  const key = publicKeyOf(id);
  const sig = signatureOf(signature);
  return key !== null && sig !== null && verify(key, bytes, sig);
}

const byId = <T extends { id: string }>(x: T, y: T) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/**
 * Whether every hand-over is one its primary could have signed: at growing
 * versions no later than the document's, each to another device, each
 * signed by the primary it replaces, starting at the founder.
 */
function verifyChain(doc: RosterDoc): boolean {
  let primary = doc.group;
  let version = 0;
  for (const h of doc.handovers ?? []) {
    if (h.version <= version || h.version > doc.version || h.to === primary || publicKeyOf(h.to) === null) return false;
    if (!checks(primary, handoverBytes(doc.group, doc.founding, h), h.sig)) return false;
    primary = h.to;
    version = h.version;
  }
  return true;
}

/**
 * Whether a document is one the primary could have signed: members sorted
 * by id, each once and each a device id added at a version no later than
 * this one, the primary among them and not a phone, a dissolved one naming
 * the primary alone, every hand-over good, and the signature good of the
 * primary at this version (`signerAt`).
 */
export function verifyRoster(doc: RosterDoc): boolean {
  const { members } = doc;
  for (let i = 1; i < members.length; i++) if (!(members[i - 1].id < members[i].id)) return false;
  if (members.some((m) => m.addedVersion > doc.version)) return false;
  const primary = members.find((m) => m.id === primaryOf(doc));
  if (!primary || primary.kind === 'phone') return false;
  if (doc.dissolved && members.length !== 1) return false;
  if (!members.every((m) => publicKeyOf(m.id) !== null)) return false;
  if (!verifyChain(doc)) return false;
  return checks(signerAt(doc, doc.version), rosterBytes(doc), doc.sig);
}

/** Signed by the device itself or by one of its group's primaries (`primariesOf`), and good. */
export function verifyDescription(d: Description, primaries: readonly string[]): boolean {
  if (d.by !== d.id && !primaries.includes(d.by)) return false;
  return checks(d.by, descriptionBytes(d), d.sig);
}

/**
 * Signed by the device that left. Whether it may leave is the document's to
 * say (`holds`): the primary leaving dissolves the group instead, and a
 * founder that handed the role on leaves as any member does.
 */
export function verifyLeft(n: LeftNotice): boolean {
  return checks(n.id, leftBytes(n), n.sig);
}

/**
 * Signatures checked here, by what was signed: a roster sent again costs no
 * check. Bounded; the oldest goes first.
 */
const VERIFIED_CACHE_MAX = 1024;
const verified = new Map<string, true>();

function verifiedOnce(key: string, check: () => boolean): boolean {
  if (verified.has(key)) {
    verified.delete(key);
    verified.set(key, true);
    return true;
  }
  if (!check()) return false;
  verified.set(key, true);
  if (verified.size > VERIFIED_CACHE_MAX) verified.delete(verified.keys().next().value!);
  return true;
}

const named = (doc: RosterDoc, id: string) => doc.members.some((m) => m.id === id);

/** Each part in a fixed order, so the same part reads the same whatever its keys' order. */
const docKey = (d: RosterDoc) => [
  d.group, d.founding, d.version, d.members.map((m) => [m.id, m.kind, m.addedAt, m.addedVersion]), d.dissolved === true, d.sig,
  ...(d.handovers?.length ? [d.handovers.map((h) => [h.to, h.version, h.sig])] : []),
];
const descriptionKey = (d: Description) => JSON.stringify([d.id, d.name, d.os, d.links, d.describedAt, d.by, d.sig]);
const leftKey = (n: LeftNotice) => [n.id, n.group, n.founding, n.version, n.at, n.sig];

/**
 * A left notice holds while no version names its device as added above the
 * notice's version: a later version that merely still names it (signed
 * before the primary heard of the notice) does not void it; adding the
 * device again does. Only for this group, and only while the document names
 * the device: once the primary leaves it out, the notice has nothing left to say.
 */
function holds(doc: RosterDoc, n: LeftNotice): boolean {
  if (doc.dissolved || n.group !== doc.group || n.founding !== doc.founding || n.id === primaryOf(doc)) return false;
  const member = doc.members.find((m) => m.id === n.id);
  return member !== undefined && member.addedVersion <= n.version;
}

/**
 * Of two descriptions of one device: the device's own over the primary's
 * now (`primary`), that over an earlier primary's, then the later, then the
 * larger. A primary that handed its role on cannot outrank the one after it
 * by dating its word ahead.
 */
function better(a: Description, b: Description, primary: string): Description {
  const rank = (d: Description) => (d.by === d.id ? 2 : d.by === primary ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(b) > rank(a) ? b : a;
  if (a.describedAt !== b.describedAt) return b.describedAt > a.describedAt ? b : a;
  return descriptionKey(b) > descriptionKey(a) ? b : a;
}

/**
 * What a state keeps once its document is known: one description per
 * member, signed by the member or this group's primary; one left notice per
 * member while it holds (the highest version); nothing at all without a
 * document. Sorted by id, so one state reads one way. No signature is
 * checked here.
 */
export function normalize(state: RosterState): RosterState {
  const doc = state.roster;
  if (!doc) return EMPTY_ROSTER;
  const primaries = primariesOf(doc);
  const descriptions = new Map<string, Description>();
  for (const d of state.descriptions) {
    if (!named(doc, d.id) || (d.by !== d.id && !primaries.includes(d.by))) continue;
    const held = descriptions.get(d.id);
    descriptions.set(d.id, held ? better(held, d, primaryOf(doc)) : d);
  }
  const left = new Map<string, LeftNotice>();
  for (const n of state.left) {
    if (!holds(doc, n)) continue;
    const held = left.get(n.id);
    if (!held || n.version > held.version || (n.version === held.version && n.sig > held.sig)) left.set(n.id, n);
  }
  return { roster: doc, descriptions: [...descriptions.values()].sort(byId), left: [...left.values()].sort(byId) };
}

/** The ids the group holds now: the document's members, less those whose notice holds. */
export function memberIds(state: RosterState): string[] {
  const doc = state.roster;
  if (!doc || doc.dissolved) return [];
  const gone = new Set(state.left.filter((n) => holds(doc, n)).map((n) => n.id));
  return doc.members.filter((m) => !gone.has(m.id)).map((m) => m.id);
}

/**
 * Every member the group holds now, with its best description. A member
 * with none (never the case once the primary added it) reads by its id.
 */
export function rosterMembers(state: RosterState): MemberView[] {
  const doc = state.roster;
  if (!doc) return [];
  const ids = new Set(memberIds(state));
  return doc.members.filter((m) => ids.has(m.id)).map((m) => {
    const d = descriptionOf(state, m.id);
    return {
      ...m, name: d?.name ?? m.id.slice(0, 8), os: d?.os ?? '', links: d?.links ?? false, primary: m.id === primaryOf(doc),
    };
  });
}

/** The best description of `id` held, or null. */
export function descriptionOf(state: RosterState, id: string): Description | null {
  const primaries = state.roster ? primariesOf(state.roster) : [];
  const primary = state.roster ? primaryOf(state.roster) : '';
  const all = state.descriptions.filter((d) => d.id === id && (d.by === id || primaries.includes(d.by)));
  return all.length === 0 ? null : all.reduce((a, b) => better(a, b, primary));
}

/**
 * The group this device belongs to, kept apart from the document
 * (`GroupStorage.membership`): its founder's id — while a ceremony named
 * only the primary, that primary's, which a hand-over may have made other
 * than the founder — its founding id (null while a ceremony named only the primary), the highest version taken of it, and
 * whether this device is still a member (false once it left, was removed or
 * the group was dissolved, at `version`). `left`: a ceremony joined the
 * primary of a group this device had left; that founding's versions up to
 * the one it left at stay refused, so a stale one is not taken for a re-add.
 * `ended`: why this device stopped being a member when it was not its own
 * doing, kept until the user acknowledges the notice (`GroupEnded`).
 */
export type Membership = {
  group: string; founding: string | null; version: number; member: boolean; left?: { founding: string; version: number };
  ended?: GroupEnded;
  /**
   * While a join waits for its primary's first roster (`founding` null):
   * when the code it was made with stops working (epoch ms); past it, the
   * join is dropped (`GroupMember.pendingJoin`).
   */
  expires?: number;
};

/**
 * Why a device stopped being a member by another's hand, for its one-time
 * notice (canvas 50m, 50n): the primary `by` dissolved the group or removed
 * this device. Nothing reads it but that notice: it decides no roster.
 */
export const GroupEndedSchema = z.object({
  why: z.enum(['dissolved', 'removed']), by: z.object({ id: z.string(), name: z.string() }),
});
export type GroupEnded = z.infer<typeof GroupEndedSchema>;

/**
 * Whether `doc` is of the group `m` names. While a ceremony named only the
 * primary (`founding` null), `m.group` is that primary, which may be another
 * than the founder once the role was handed on, or one that handed it on
 * since.
 */
export function ofGroup(doc: Pick<RosterDoc, 'group' | 'founding' | 'handovers'>, m: Membership): boolean {
  if (m.founding === null) return primariesOf(doc).includes(m.group);
  return doc.group === m.group && m.founding === doc.founding;
}

export type TakeOptions = {
  /** This device. */
  self: string;
  /** This device's group (`Membership`); null when it has none. */
  membership: Membership | null;
  /** The device `incoming` came from: while a join knows only its primary, only that primary's own word counts. */
  from?: string;
  /** `incoming` was written or checked here already: no signature is checked again. */
  trusted?: boolean;
};

/**
 * `held` with what it takes of `incoming`, normalized. Only while this
 * device is a member of a group, and only a document its primary signed:
 * - Its founding known: of that founding, at a version above the highest
 *   taken of it — or that very version, while no document is held (one
 *   stored was dropped): the primary signs one document per version. Its
 *   hand-overs begin with those of the document held: a primary that
 *   handed its role on cannot sign the group back to itself.
 * - Its founding not known yet (a ceremony named only the primary): one
 *   that names this device, not dissolved, of a chain the primary the
 *   ceremony named is part of (`ofGroup`), sent by that primary itself or
 *   by the primary now, should the role have passed on before the first
 *   roster came; its founding is then the group's (`GroupMember.setRoster`).
 * A device in no group, or whose group ended, adopts nothing: it joins only
 * through a ceremony (`GroupMember.joinGroup`). The versions of a founding
 * this device left stay refused up to where it left (`Membership.left`).
 * Then each description and left notice that verifies and that the
 * document leaves room for (`normalize`).
 */
export function takeRoster(held: RosterState, incoming: RosterState, opts: TakeOptions): RosterState {
  const ok = (key: string, check: () => boolean) => opts.trusted === true || verifiedOnce(key, check);
  const m = opts.membership;
  let doc = held.roster && (m === null || ofGroup(held.roster, m)) ? held.roster : null;
  const theirs = incoming.roster;
  if (theirs && m !== null && m.member && ofGroup(theirs, m) && ok(`r${JSON.stringify(theirs)}`, () => verifyRoster(theirs))) {
    const stale = m.left !== undefined && theirs.founding === m.left.founding && theirs.version <= m.left.version;
    if (stale) {
      // A version of the founding it left, at or below where it left: refused.
    } else if (m.founding === null) {
      const sender = opts.from === m.group || opts.from === primaryOf(theirs);
      if (!theirs.dissolved && named(theirs, opts.self) && sender) doc = theirs;
    } else {
      const relearn = doc === null && theirs.version === m.version;
      const newer = theirs.version > m.version && (doc === null || (theirs.version > doc.version && extendsChain(doc, theirs)));
      if (relearn || newer) doc = theirs;
    }
  }
  // A document of a group this device holds no longer (it joined another by a ceremony) is not kept.
  if (doc === null && held.roster && m !== null && !ofGroup(held.roster, m) && m.member) return held;
  if (!doc) return EMPTY_ROSTER;
  const base = normalize({ ...held, roster: doc });
  const primaries = primariesOf(doc);
  const descriptions = [...base.descriptions];
  for (const d of incoming.descriptions) {
    if (!named(doc, d.id) || (d.by !== d.id && !primaries.includes(d.by))) continue;
    const i = descriptions.findIndex((x) => x.id === d.id);
    if (i >= 0 && better(descriptions[i], d, primaryOf(doc)) === descriptions[i]) continue;
    if (!ok(`d${JSON.stringify(d)}`, () => verifyDescription(d, primaries))) continue;
    if (i >= 0) descriptions[i] = d;
    else descriptions.push(d);
  }
  const left = [...base.left];
  for (const n of incoming.left) {
    if (!holds(doc, n) || left.some((x) => x.id === n.id && x.version >= n.version)) continue;
    if (ok(`l${JSON.stringify(n)}`, () => verifyLeft(n))) left.push(n);
  }
  return normalize({ roster: doc, descriptions, left });
}

/** The whole state as one string: what a store compares to tell a change. */
export function rosterKey(state: RosterState): string {
  const s = normalize(state);
  return JSON.stringify([s.roster && docKey(s.roster), s.descriptions.map(descriptionKey), s.left.map(leftKey)]);
}

/**
 * A state exactly as sent, nothing dropped (`normalize` drops a notice
 * without its document): what an acknowledgement names (`roster_ack`).
 */
export function exitDigest(state: RosterState): string {
  return bytesToHex(sha256(encoder.encode(JSON.stringify([
    state.roster && docKey(state.roster), state.descriptions.map(descriptionKey), state.left.map(leftKey),
  ]))));
}

/** What two members compare: a hash of everything they hold of the group. */
export function rosterDigest(state: RosterState): string {
  return bytesToHex(sha256(encoder.encode(rosterKey(state))));
}

/** A member as an add names it: the kind the pairing proved. */
export type NewMember = Pick<RosterMember, 'id' | 'kind'>;

function signRoster(signer: Identity, doc: Omit<RosterDoc, 'sig'>): RosterDoc {
  const members = [...doc.members].sort(byId);
  const unsigned: Omit<RosterDoc, 'sig'> = { group: doc.group, founding: doc.founding, version: doc.version, members };
  if (doc.dissolved) unsigned.dissolved = true;
  if (doc.handovers?.length) unsigned.handovers = doc.handovers;
  return { ...unsigned, sig: signed(signer, rosterBytes(unsigned)) };
}

/**
 * Version 1 of a new group, signed by its founder, which is its primary:
 * the founder and `others`, under a founding id chosen at random now, so no
 * document or notice of an earlier group of the same primary holds in it.
 * Null for a phone, which is never primary, or past `ROSTER_MAX_ENTRIES`.
 */
export function foundRoster(signer: Identity, kind: string, others: NewMember[], now: number): RosterDoc | null {
  const group = deviceId(signer.publicKey);
  if (kind === 'phone') return null;
  const ids = new Set([group]);
  const version = 1;
  const founding = toBase64Url(randomBytes(FOUNDING_BYTES));
  const members: RosterMember[] = [{ id: group, kind, addedAt: now, addedVersion: version }];
  for (const o of others) {
    if (ids.has(o.id)) continue;
    ids.add(o.id);
    members.push({ id: o.id, kind: o.kind, addedAt: now, addedVersion: version });
  }
  if (members.length > ROSTER_MAX_ENTRIES) return null;
  return signRoster(signer, { group, founding, version, members });
}

/**
 * The next version, signed by the primary, with `add` named (a member
 * already named keeps its entry) and `remove` left out: one above `doc`'s,
 * and above `highest`, the highest this primary signed for this group. Null
 * when `signer` is not this group's primary, the group was dissolved, the
 * primary would leave itself out, or a bound would be passed.
 */
export function nextRoster(
  doc: RosterDoc, signer: Identity, change: { add?: NewMember[]; remove?: string[] }, now: number, highest = 0,
): RosterDoc | null {
  if (deviceId(signer.publicKey) !== primaryOf(doc) || doc.dissolved) return null;
  const remove = new Set(change.remove ?? []);
  if (remove.has(primaryOf(doc))) return null;
  const version = Math.max(doc.version, highest) + 1;
  const members = doc.members.filter((m) => !remove.has(m.id));
  for (const a of change.add ?? []) {
    if (members.some((m) => m.id === a.id)) continue;
    members.push({ id: a.id, kind: a.kind, addedAt: now, addedVersion: version });
  }
  if (members.length > ROSTER_MAX_ENTRIES || version > ROSTER_MAX_VERSION) return null;
  return signRoster(signer, { group: doc.group, founding: doc.founding, version, members, handovers: doc.handovers });
}

/**
 * The next version, signed by the primary, that hands its role to the
 * member `to`: from it on, `to` signs every version and alone adds and
 * removes members, and `signer` stays a member like any other. Null when
 * `signer` is not the primary, the group was dissolved, `to` is not a
 * member or is a phone or the primary itself, or a bound would be passed.
 */
export function handOverRoster(doc: RosterDoc, signer: Identity, to: string, highest = 0): RosterDoc | null {
  const self = deviceId(signer.publicKey);
  if (self !== primaryOf(doc) || doc.dissolved || to === self) return null;
  const member = doc.members.find((m) => m.id === to);
  if (!member || member.kind === 'phone') return null;
  const chain = doc.handovers ?? [];
  const version = Math.max(doc.version, highest) + 1;
  if (chain.length >= ROSTER_MAX_HANDOVERS || version > ROSTER_MAX_VERSION) return null;
  const h = { to, version };
  const handover: Handover = { ...h, sig: signed(signer, handoverBytes(doc.group, doc.founding, h)) };
  return signRoster(signer, { group: doc.group, founding: doc.founding, version, members: doc.members, handovers: [...chain, handover] });
}

/** The last version of a group whose primary left: it names the primary alone. Null as `nextRoster`. */
export function dissolveRoster(doc: RosterDoc, signer: Identity, highest = 0): RosterDoc | null {
  const version = Math.max(doc.version, highest) + 1;
  const self = primaryOf(doc);
  if (deviceId(signer.publicKey) !== self || doc.dissolved || version > ROSTER_MAX_VERSION) return null;
  const primary = doc.members.filter((m) => m.id === self);
  return signRoster(signer, {
    group: doc.group, founding: doc.founding, version, members: primary, dissolved: true, handovers: doc.handovers,
  });
}

/**
 * `id` described by `signer` (the device itself, or its primary). Later
 * than `previous` by the same signer even on a clock that went back, so the
 * newer word wins everywhere.
 */
export function describeDevice(
  id: string, about: RosterAbout, signer: Identity, now: number, previous: Description | null = null,
): Description {
  const by = deviceId(signer.publicKey);
  const describedAt = previous && previous.by === by ? Math.max(now, previous.describedAt + 1) : now;
  const unsigned = { id, name: about.name, os: about.os, links: about.links, describedAt, by };
  return { ...unsigned, sig: signed(signer, descriptionBytes(unsigned)) };
}

/** `signer`'s notice that it left the group of `doc`, at the version it holds. */
export function leftNotice(signer: Identity, doc: RosterDoc, now: number): LeftNotice {
  const unsigned = { id: deviceId(signer.publicKey), group: doc.group, founding: doc.founding, version: doc.version, at: now };
  return { ...unsigned, sig: signed(signer, leftBytes(unsigned)) };
}
