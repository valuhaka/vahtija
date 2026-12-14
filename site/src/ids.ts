/**
 * Every page about one thing (a vote, a meeting, a representative, a party,
 * a place) lives at /<segment>/<uuid>/<slug>/: the uuid is its permanent
 * address and the slug a readable name that may change. Any other address
 * of the same thing (the uuid alone, the slug alone, an old slug or a
 * meeting's old numeric id) redirects there (src/worker.ts).
 *
 * Votes and people have their uuid in the database (pipeline/votes.py,
 * pipeline/people.py). Meetings, parties and places get a uuid5 of what
 * identifies them: a meeting its address at the publisher, a party and an
 * organisation their slug. The namespaces below are uuid5(NAMESPACE_URL,
 * 'https://github.com/valuhaka/vahti/<kind>'); never change them, the ids
 * are public addresses.
 *
 * Plain TypeScript, no node:crypto, so the Worker and the browser can make
 * the same addresses.
 */
import { fold } from './client/fold.ts';
import { shortVoteName } from './render/vote-name.ts';

export const MEETING_NAMESPACE = '0f00c223-9abd-53dd-97f4-95c5c3c8e207';
export const PARTY_NAMESPACE = '9466683c-ca4f-55ba-948a-4a78ff78d2d8';
export const ORGANISATION_NAMESPACE = 'ef6f10e2-e698-5148-9a5f-0269f1923337';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(text: string): boolean {
  return UUID_RE.test(text);
}

function sha1(bytes: Uint8Array): Uint8Array {
  const words = new Uint32Array(80);
  const length = bytes.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, length * 8);
  view.setUint32(padded.length - 8, Math.floor((length * 8) / 2 ** 32));
  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = words[i - 3]! ^ words[i - 8]! ^ words[i - 14]! ^ words[i - 16]!;
      words[i] = (x << 1) | (x >>> 31);
    }
    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (((a << 5) | (a >>> 27)) + f + e + k + words[i]!) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = t;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => outView.setUint32(i * 4, h));
  return out;
}

const cache = new Map<string, string>();

/** RFC 4122 version 5 uuid of a name in a namespace; the same as pipeline's uuid.uuid5. */
export function uuid5(namespace: string, name: string): string {
  const key = `${namespace} ${name}`;
  const known = cache.get(key);
  if (known) return known;
  const ns = namespace.replace(/-/g, '');
  const text = new TextEncoder().encode(name);
  const input = new Uint8Array(16 + text.length);
  for (let i = 0; i < 16; i++) input[i] = parseInt(ns.slice(i * 2, i * 2 + 2), 16);
  input.set(text, 16);
  const b = sha1(input).subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (cache.size > 10_000) cache.clear();
  cache.set(key, id);
  return id;
}

export function meetingUuid(sourceUrl: string): string {
  return uuid5(MEETING_NAMESPACE, sourceUrl);
}

export function partyUuid(slug: string): string {
  return uuid5(PARTY_NAMESPACE, slug);
}

export function organisationUuid(slug: string): string {
  return uuid5(ORGANISATION_NAMESPACE, slug);
}

/** Longest slug, before a meeting's date. */
export const SLUG_MAX = 60;

/** Text as an address segment: "Talousarvio 2027 (päätös)" to "talousarvio-2027-paatos", cut at a word. */
export function slugify(text: string, max = SLUG_MAX): string {
  const words = fold(text).split(' ').filter(Boolean);
  let out = '';
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > max) return out || w.slice(0, max);
    out = next;
  }
  return out;
}

/** What a meeting's address is made of. */
export interface MeetingKey {
  uuid: string;
  organisation_slug: string;
  body_fi: string;
  held_on: string;
}

/** "tampere-kaupunginvaltuusto-2026-03-02". */
export function meetingSlug(m: Omit<MeetingKey, 'uuid'>): string {
  return `${slugify(`${m.organisation_slug} ${m.body_fi}`)}-${m.held_on.slice(0, 10)}`;
}

/** What a vote's address is made of. */
export interface VoteKey {
  uuid: string;
  item_title?: string | null;
  question: string;
}

/** The vote's item, short ("sairausvakuutuslain-2-ja-3-luvun-muutos"), else its question. */
export function voteSlug(v: Omit<VoteKey, 'uuid'>): string {
  const title = v.item_title?.trim() || v.question;
  return slugify(shortVoteName(title)) || slugify(v.question) || 'aanestys';
}
