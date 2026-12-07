/**
 * A vote's uuid, its permanent address (/aanestykset/<uuid>/), computed the
 * way pipeline/votes.py does (vote_identity, vote_uuid). The pipeline stores
 * it; the site computes it only for a vote stored without one, so that every
 * vote still gets its own page and every link to it goes there rather than
 * back to the meeting. Keep in step with pipeline/votes.py.
 */
import { createHash } from 'node:crypto';

/** uuid5(NAMESPACE_URL, 'https://github.com/valuhaka/vahti/vote'), as in pipeline/votes.py. */
export const VOTE_NAMESPACE = '8a1855d9-3ed2-522d-9944-48cc5af24f3d';

/** RFC 4122 version 5 uuid of a name in a namespace. */
export function uuid5(namespace: string, name: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  const b = hash.subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** What a vote's uuid is made from: the source's own id, else the meeting's address, the § and the vote's number. */
export function voteIdentity(externalId: string | null, meetingUrl: string, sectionNo: string | null, seq: number): string {
  return externalId ? externalId : `${meetingUrl}#§${sectionNo ?? ''}/${seq}`;
}

export function voteUuid(externalId: string | null, meetingUrl: string, sectionNo: string | null, seq: number): string {
  return uuid5(VOTE_NAMESPACE, voteIdentity(externalId, meetingUrl, sectionNo, seq));
}
