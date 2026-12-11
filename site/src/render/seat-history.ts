/**
 * A council's seats per party over every election it has results for
 * (table election_result, pipeline/election_history.py): one line per
 * party, x the election day, y the seats won. Inline SVG, no script.
 *
 * The parties that won seats in the latest election are drawn in their
 * colours and named at the right end of their lines. The rest (parties
 * that no longer exist or no longer sit) are hidden until the checkbox
 * above the plot is ticked (CSS :has, style.css); their scale is kept, so
 * ticking it does not move the other lines. A party that sat out an
 * election has a gap there, not a zero.
 */
import type { ElectionResult, Party } from '../db/index.ts';
import { formatNumber, getDictionary, type Locale } from '../i18n/index.ts';
import { OTHER_COLOUR, partyColour } from '../party-colours.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { partyAbbreviation, partyName } from './person.ts';

/** What the plot needs: one council's results and Vahti's parties by slug. */
export interface SeatHistoryData {
  results: readonly ElectionResult[];
  parties: ReadonlyMap<string, Party>;
}

interface Series {
  key: string;
  label: string;
  name: string;
  colour: string;
  current: boolean;
  /** Seats by election day; a day missing is an election the party did not win seats in or stand in. */
  seats: Map<string, number>;
}

const W = 720;
const H = 280;
const PAD = { left: 34, right: 84, top: 12, bottom: 26 };
const LABEL_GAP = 13;

const fix = (n: number) => Math.round(n * 10) / 10;

function localName(r: ElectionResult, locale: Locale): string {
  return (locale === 'sv' ? r.name_sv : locale === 'en' ? r.name_en : null) || r.name_fi || r.party;
}

/** Parties as series, current ones first by their latest seats. */
export function seatSeries(data: SeatHistoryData, locale: Locale): { days: string[]; series: Series[] } {
  const days = [...new Set(data.results.map((r) => r.held_on))].sort();
  const latest = days[days.length - 1];
  const bySeries = new Map<string, Series>();
  for (const r of data.results) {
    const party = r.party_slug ? (data.parties.get(r.party_slug) ?? null) : null;
    const key = r.party_slug ?? `x-${r.party}`;
    let s = bySeries.get(key);
    if (!s) {
      s = {
        key,
        label: party ? partyAbbreviation(party, locale) : r.party,
        name: party ? partyName(party, locale) : localName(r, locale),
        colour: r.party_slug ? partyColour({ slug: r.party_slug }) : OTHER_COLOUR,
        current: false,
        seats: new Map(),
      };
      bySeries.set(key, s);
    }
    if (r.seats > 0) s.seats.set(r.held_on, (s.seats.get(r.held_on) ?? 0) + r.seats);
  }
  for (const s of bySeries.values()) s.current = latest !== undefined && s.seats.has(latest);
  const last = (s: Series) => (latest ? (s.seats.get(latest) ?? 0) : 0);
  const peak = (s: Series) => Math.max(0, ...s.seats.values());
  const series = [...bySeries.values()]
    .filter((s) => s.seats.size > 0)
    .sort((a, b) => Number(b.current) - Number(a.current) || last(b) - last(a) || peak(b) - peak(a));
  return { days, series };
}

function niceStep(max: number): number {
  for (const step of [5, 10, 20, 25, 50, 100]) if (max / step <= 6) return step;
  return 200;
}

/** Spread labels apart vertically, keeping their order: y values in, y values out. */
function spread(ys: number[], gap: number, top: number, bottom: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) order[k]!.y = Math.max(order[k]!.y, order[k - 1]!.y + gap);
  const over = order.length > 0 ? order[order.length - 1]!.y - bottom : 0;
  if (over > 0) for (const o of order) o.y -= over;
  for (let k = order.length - 2; k >= 0; k--) order[k]!.y = Math.min(order[k]!.y, order[k + 1]!.y - gap);
  const out = new Array<number>(ys.length);
  for (const o of order) out[o.i] = Math.max(top, o.y);
  return out;
}

export function seatHistory(data: SeatHistoryData, locale: Locale, id = 'seat-history'): SafeHtml | false {
  const { days, series } = seatSeries(data, locale);
  if (days.length < 2 || series.length === 0) return false;
  const t = getDictionary(locale).seats;
  const time = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const t0 = time(days[0]!);
  const t1 = time(days[days.length - 1]!);
  const max = Math.max(...series.flatMap((s) => [...s.seats.values()]));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const x = (d: string) => fix(PAD.left + ((time(d) - t0) / (t1 - t0)) * (W - PAD.left - PAD.right));
  const y = (n: number) => fix(H - PAD.bottom - (n / top) * (H - PAD.top - PAD.bottom));

  const firstYear = Number(days[0]!.slice(0, 4));
  const lastYear = Number(days[days.length - 1]!.slice(0, 4));
  const yearStep = [10, 20, 25, 50].find((s) => (lastYear - firstYear) / s <= 7) ?? 50;
  const years: number[] = [];
  for (let yr = Math.ceil(firstYear / yearStep) * yearStep; yr <= lastYear; yr += yearStep) years.push(yr);
  const ticks: number[] = [];
  for (let n = 0; n <= top; n += step) ticks.push(n);

  const grid = raw(
    ticks
      .map(
        (n) =>
          `<line class="grid" x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(n)}" y2="${y(n)}"/><text class="axis" x="${PAD.left - 6}" y="${y(n)}" text-anchor="end" dominant-baseline="middle">${n}</text>`,
      )
      .join('') +
      years
        .map((yr) => {
          const xx = x(`${yr}-01-01`);
          return `<text class="axis" x="${xx}" y="${H - 6}" text-anchor="middle">${yr}</text>`;
        })
        .join(''),
  );

  const line = (s: Series) => {
    // Runs of consecutive elections the party won seats in.
    const runs: string[][] = [];
    let run: string[] = [];
    for (const d of days) {
      if (s.seats.has(d)) run.push(d);
      else if (run.length > 0) {
        runs.push(run);
        run = [];
      }
    }
    if (run.length > 0) runs.push(run);
    const paths = runs
      .filter((r) => r.length > 1)
      .map((r) => `<polyline points="${r.map((d) => `${x(d)},${y(s.seats.get(d)!)}`).join(' ')}"/>`)
      .join('');
    const dots = [...s.seats]
      .map(
        ([d, n]) =>
          `<circle cx="${x(d)}" cy="${y(n)}" r="3"><title>${escape(`${s.label} ${d.slice(0, 4)}: ${formatNumber(n, locale)}`)}</title></circle>`,
      )
      .join('');
    return html`<g class="seat-line${s.current ? '' : ' past'}" style="--party: ${s.colour}"><title>${s.name}</title>${raw(paths + dots)}</g>
`;
  };

  const latest = days[days.length - 1]!;
  const current = series.filter((s) => s.current);
  const labelYs = spread(
    current.map((s) => y(s.seats.get(latest)!)),
    LABEL_GAP,
    PAD.top,
    H - PAD.bottom,
  );
  // Each label has a dot in the party's colour, joined to its line's end when
  // it had to move away from it, so two parties with the same seats stay apart.
  const endX = x(latest);
  const labelX = W - PAD.right + 8;
  const labels = raw(
    current
      .map((s, i) => {
        const from = y(s.seats.get(latest)!);
        const to = fix(labelYs[i]!);
        return `<g class="seat-label-row" style="--party: ${s.colour}"><polyline class="seat-leader" points="${endX},${from} ${labelX - 2},${to} ${labelX + 2},${to}"/><circle class="seat-label-dot" cx="${labelX + 6}" cy="${to}" r="4"/><text class="seat-label" x="${labelX + 14}" y="${to}" dominant-baseline="middle"><tspan class="seat-label-n">${s.seats.get(latest)}</tspan> ${escape(s.label)}</text></g>`;
      })
      .join(''),
  );
  const past = series.filter((s) => !s.current);
  // One link per site the numbers are from.
  const sources = new Map<string, string>();
  for (const r of data.results) {
    try {
      const host = new URL(r.source).hostname.replace(/^www\./, '');
      if (!sources.has(host)) sources.set(host, r.source);
    } catch {
      // Not a URL: nothing to link.
    }
  }
  const summary = current.map((s) => `${s.label} ${s.seats.get(latest)}`).join(', ');

  return html`<figure class="seat-history" aria-labelledby="${id}-heading">
<div class="seat-history-head">
<h2 id="${id}-heading">${t.history} <span class="muted count">${days[0]!.slice(0, 4)}–${latest.slice(0, 4)}</span></h2>
${past.length > 0 && html`<label><input type="checkbox" class="past-toggle"> ${t.formerParties}</label>`}
</div>
<div class="seat-history-plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t.history} ${days[0]!.slice(0, 4)}–${latest.slice(0, 4)}: ${summary}">
${grid}
${past.map(line)}${current.map(line)}${labels}
</svg></div>
${
  past.length > 0 &&
  html`<ul class="seat-legend past">
${past.map((s) => html`<li><span class="swatch" style="background: ${s.colour}"></span>${s.name}${s.label !== s.name && html` <span class="muted">${s.label}</span>`}</li>\n`)}</ul>`
}${sources.size > 0 && html`<figcaption class="muted seat-sources">${t.historySources}: ${[...sources].map(([host, u], i) => html`${i > 0 && ', '}<a href="${u}">${host}</a>`)}</figcaption>`}
</figure>`;
}

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
