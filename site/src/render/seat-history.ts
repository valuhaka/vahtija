/**
 * A council's seats per party over every election it has results for
 * (table election_result, pipeline/election_history.py), as sparklines:
 * one row per party with its name, a line of its seats from the first
 * election to the last, and its seats now. Every row shares the time axis;
 * each line is scaled to its own party's most seats, which the row's
 * tooltip gives. Inline SVG, no script.
 *
 * The parties that won seats in the latest election come first, largest
 * first. The rest (parties that no longer exist or no longer sit) are
 * hidden until the checkbox above is ticked (CSS :has, style.css). A party
 * that sat out an election has a gap there, not a zero.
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

const SW = 240;
const SH = 28;
const DOT = 3;

export function seatHistory(data: SeatHistoryData, locale: Locale, id = 'seat-history'): SafeHtml | false {
  const { days, series } = seatSeries(data, locale);
  if (days.length < 2 || series.length === 0) return false;
  const t = getDictionary(locale).seats;
  const time = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const t0 = time(days[0]!);
  const t1 = time(days[days.length - 1]!);
  const x = (d: string) => fix(DOT + ((time(d) - t0) / (t1 - t0)) * (SW - 2 * DOT));
  const latest = days[days.length - 1]!;
  const first = days[0]!.slice(0, 4);
  const last = latest.slice(0, 4);

  const spark = (s: Series) => {
    const top = Math.max(...s.seats.values());
    const y = (n: number) => fix(SH - DOT - (n / top) * (SH - 2 * DOT));
    // Runs of consecutive elections the party won seats in; a lone one is a dot.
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
    const marks = runs
      .map((r) =>
        r.length > 1
          ? `<polyline points="${r.map((d) => `${x(d)},${y(s.seats.get(d)!)}`).join(' ')}"/>`
          : `<path class="spark-dot" d="M${x(r[0]!)} ${y(s.seats.get(r[0]!)!)}h0"/>`,
      )
      .join('');
    const lastDay = [...s.seats.keys()].sort().at(-1)!;
    // Dots are zero-length round-capped paths, so the stretched viewBox keeps them round.
    const end = `<path class="spark-end" d="M${x(lastDay)} ${y(s.seats.get(lastDay)!)}h0"/>`;
    const span = [...s.seats.keys()].sort();
    const [from, to] = [span[0]!.slice(0, 4), span.at(-1)!.slice(0, 4)];
    const years = from === to ? from : `${from}–${to}`;
    const tip = `${s.name}: ${years}, ${t.peak} ${formatNumber(top, locale)}`;
    return html`<li class="spark-row${s.current ? '' : ' past'}" style="--party: ${s.colour}" title="${tip}">
<span class="spark-name"><span class="swatch" aria-hidden="true"></span>${s.label}</span>
<svg class="spark" viewBox="0 0 ${SW} ${SH}" preserveAspectRatio="none" role="img" aria-label="${tip}">${raw(marks + end)}</svg>
<span class="spark-now">${s.current ? formatNumber(s.seats.get(latest)!, locale) : ''}</span>
</li>
`;
  };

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
  const past = series.filter((s) => !s.current);

  return html`<figure class="seat-history" aria-labelledby="${id}-heading">
<div class="seat-history-head">
<h2 id="${id}-heading">${t.history}</h2>
${past.length > 0 && html`<label><input type="checkbox" class="past-toggle"> ${t.formerParties}</label>`}
</div>
<ul class="sparks">
<li class="spark-axis" aria-hidden="true"><span></span><span class="spark-years"><span>${first}</span><span>${last}</span></span><span></span></li>
${series.map(spark)}</ul>
${sources.size > 0 && html`<figcaption class="muted seat-sources">${t.historySources}: ${[...sources].map(([host, u], i) => html`${i > 0 && ', '}<a href="${u}">${host}</a>`)}</figcaption>`}
</figure>`;
}
