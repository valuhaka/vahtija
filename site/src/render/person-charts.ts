/**
 * Two rings on a representative's page, drawn as inline SVG from the
 * ballots the page already has, so they need no image files: the page is
 * rendered on request by the Worker (src/pages.ts), and the rings with it.
 *
 *   how they voted   yes, no, blank and absent among their recorded votes,
 *                    the count in the middle
 *   party line       the share of the votes they were present for in which
 *                    they voted as their party's majority did
 *
 * Colours are CSS variables (--vote-yes and the like), so night mode
 * recolours them.
 */
import { formatNumber, getDictionary, type Locale } from '../i18n/index.ts';
import type { PersonBallot } from '../db/index.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { recordedTip } from './recorded.ts';

const CHOICES = ['yes', 'no', 'blank', 'absent'] as const;
type Part = { key: string; value: number };

/** A ring of parts, from the top, clockwise. Radius 15.9155 makes the circumference 100. */
function ring(parts: readonly Part[], centre: string, label: string): SafeHtml {
  const total = parts.reduce((n, p) => n + p.value, 0);
  let offset = 25;
  const arcs = parts
    .filter((p) => p.value > 0)
    .map((p) => {
      const share = (100 * p.value) / total;
      const arc = `<circle class="arc arc-${p.key}" cx="21" cy="21" r="15.9155" stroke-dasharray="${share.toFixed(3)} ${(100 - share).toFixed(3)}" stroke-dashoffset="${offset.toFixed(3)}"/>`;
      offset -= share;
      return arc;
    })
    .join('');
  return html`<svg class="ring" viewBox="0 0 42 42" width="132" height="132" role="img" aria-label="${label}"><circle class="arc-track" cx="21" cy="21" r="15.9155"/>${raw(arcs)}<text x="21" y="21" class="ring-centre" text-anchor="middle" dominant-baseline="central">${centre}</text></svg>`;
}

export function personCharts(ballots: readonly PersonBallot[], locale: Locale): SafeHtml | false {
  if (ballots.length === 0) return false;
  const t = getDictionary(locale);
  const counts = CHOICES.map((c) => ({ key: c, value: ballots.filter((b) => b.choice === c).length }));
  const present = ballots.filter((b) => b.choice !== 'absent' && b.party_majority !== null);
  const same = present.filter((b) => b.choice === b.party_majority).length;
  const share = present.length > 0 ? Math.round((100 * same) / present.length) : null;
  const legend = counts.map(
    (c) => html`<li><span class="swatch swatch-${c.key}" aria-hidden="true"></span>${t.votes[c.key]} <b>${formatNumber(c.value, locale)}</b></li>`,
  );
  const how = `${t.person.voteCount}: ${counts.map((c) => `${t.votes[c.key]} ${c.value}`).join(', ')}`;
  return html`<div class="person-charts">
<figure>
${ring(counts, formatNumber(ballots.length, locale), how)}
<figcaption>${t.person.voteCount}${recordedTip(locale)}
<ul class="ring-legend">${legend}</ul></figcaption>
</figure>
${
  share !== null &&
  html`<figure>
${ring(
  [
    { key: 'same', value: same },
    { key: 'other', value: present.length - same },
  ],
  `${formatNumber(share, locale)} %`,
  `${t.person.partyLine}: ${share} %`,
)}
<figcaption>${t.person.partyLine}</figcaption>
</figure>`
}
</div>`;
}
