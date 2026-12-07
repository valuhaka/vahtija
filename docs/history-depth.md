# How far back the records go online

Surveyed 4 December 2026. The question: before anyone opens a paper archive,
how much council and board history can Vahtija collect online for Eduskunta, the
21 welfare counties and the municipalities?

## Summary

- **Eduskunta** is digitised far back. Per-MP plenary votes are machine readable
  in the open data API from October 1996 (`SaliDBAanestys`), the MP register
  covers every member since 1907 (`MemberOfParliament`, 2,677 rows), and the
  parliamentary papers (valtiopäiväasiakirjat) are scanned PDFs on eduskunta.fi
  back to 1907. Before 1996 the votes would have to be read from those scans;
  no paper archive is needed.
- **Welfare counties** started on 1 March 2022 (first councils met in March
  2022). Only five of the 16 we can read still show that first meeting
  (Keski-Uusimaa, Länsi-Uusimaa, Pirkanmaa, Vantaa–Kerava, and Pohjois-Savo
  from December 2022). The rest show 1 to 3 years. Five counties on Tweb could
  not be read from here, and Etelä-Karjala (M-Files) has no adapter.
  Predecessor joint authorities (hospital districts, sote kuntayhtymät) were not
  surveyed; their records passed to the counties in 2023.
- **Municipalities** keep a rolling window, not a fixed start date. Of the 138
  municipalities we read, 58 show about two years (earliest meeting in December
  2024), 20 show one year, and only 15 reach back to 2020–2021. The window
  moves: a meeting page that drops off the list is deleted from the server
  (Askola's November 2024 board meeting now returns an empty file). Helsinki's
  Ahjo is the exception and goes back to 2012.
- **First scouting round:** no, it found no limits. It only listed meetings from
  1 June 2025, so it never looked further back.
- **The law** does not require anyone to publish or digitise old minutes. It
  requires minutes to go online, and it requires them to be kept forever, but
  not online. Details below.

What this means for Vahtija: anything older than the online window has to come
from the municipality's own archive (on request, under the Publicity Act) or be
collected now before it drops off. A nightly collector that keeps what it reads
is the only way to build history from here on.

## Eduskunta

| Source | Covers | Form |
|---|---|---|
| Open data API, plenary votes (`SaliDBAanestys`, `SaliDBAanestysEdustaja`) | Oct 1996 → | Structured, per MP |
| Open data API, plenary sessions (`SaliDBIstunto`) | 2014 → | Structured |
| Open data API, documents (`VaskiData`) | recent years (start not checked) | XML |
| MP register (`MemberOfParliament`) | 1907 → | Structured |
| Valtiopäiväasiakirjat on eduskunta.fi | 1907 → | Scanned PDF, minutes and votes as printed |

The plenary vote rows I checked start with session 112/1996 on 1 October 1996.

## Welfare counties

Earliest meeting listed online, 4 December 2026. "Not reachable" means the Tweb
host rejected this cloud address or robots.txt disallows the pages.

| County | Platform | Council from | Board from |
|---|---|---|---|
| Etelä-Pohjanmaan hyvinvointialue | tweb | not reachable | not reachable |
| Etelä-Savon hyvinvointialue | dynasty | 2024-12-11 | 2024-12-16 |
| Itä-Uudenmaan hyvinvointialue | cloudnc | 2023-12-12 | 2024-11-28 |
| Kainuun hyvinvointialue | cloudnc | 2024-12-16 | 2024-12-09 |
| Kanta-Hämeen hyvinvointialue | dynasty | 2025-02-18 | 2025-01-13 |
| Keski-Pohjanmaan hyvinvointialue | dynasty | 2024-12-16 | 2024-12-09 |
| Keski-Suomen hyvinvointialue | dynasty | 2024-05-14 | 2024-03-26 |
| Keski-Uudenmaan hyvinvointialue | cloudnc | 2022-03-03 | 2022-03-10 |
| Kymenlaakson hyvinvointialue | tweb | not reachable | not reachable |
| Lapin hyvinvointialue | tweb | not reachable | not reachable |
| Länsi-Uudenmaan hyvinvointialue | dynasty | 2022-03-07 | 2022-03-15 |
| Pirkanmaan hyvinvointialue | cloudnc | 2022-03-08 | 2022-03-10 |
| Pohjanmaan hyvinvointialue | dynasty | 2024-09-30 | 2024-08-19 |
| Pohjois-Karjalan hyvinvointialue | dynasty | 2024-12-11 | 2024-12-18 |
| Pohjois-Pohjanmaan hyvinvointialue | cloudnc | 2025-06-02 | 2025-06-03 |
| Pohjois-Savon hyvinvointialue | dynasty | 2022-12-22 | 2022-12-07 |
| Päijät-Hämeen hyvinvointialue | tweb | not reachable | not reachable |
| Satakunnan hyvinvointialue | cloudnc | 2024-02-05 | 2024-01-16 |
| Vantaan ja Keravan hyvinvointialue | cloudnc | 2022-03-08 | 2022-03-15 |
| Varsinais-Suomen hyvinvointialue | tweb | not reachable | not reachable |

## Municipalities

Earliest meeting listed for the council or board, whichever is older, per
municipality (138 municipalities, 276 bodies):

| Earliest year | Municipalities |
|---|---|
| 2012 | 1 (Helsinki) |
| 2020 | 6 |
| 2021 | 8 |
| 2022 | 25 |
| 2023 | 20 |
| 2024 | 58 |
| 2025 | 20 |

On Dynasty the earliest dates cluster in December, which is the sign of a
rolling cut: 93 bodies start between 2 and 19 December 2024 (24 months), 22 in
December 2025 (12 months), 8 in December 2023 and 30 in December 2022 (the
council term). CloudNC sites spread more evenly, which looks like platform
migrations rather than a rolling cut.

Tweb municipalities (86 of the 292 mainland municipalities) could not be
measured: a sample of 20 Tweb hosts all reset the connection, refused with 403
or no longer resolve from this cloud address. Tweb lists every meeting a site
still publishes, so a run from a Finnish home connection would fill this gap.

Also not surveyed: the 16 municipalities that publish on their own site, and the Dynasty and
CloudNC municipalities not yet in `municipalities.yaml`. Åland is out of scope.

The per-body numbers are in
[municipalities/history-depth.csv](municipalities/history-depth.csv),
including the number of meetings per year. The survey script is
`scripts/scout_history_depth.py`.

## The law

**Kuntalaki 410/2015, 140 §** (applied from the council term that began on
1 June 2017, 147 §): the minutes of the council, the board and committees, with
appeal instructions, are kept available in the public network after they are
checked. Personal data must be removed from the network when the appeal period
ends. The law sets no minimum time the minutes must stay online, and no duty to
put older minutes online. 108 § sets 14 days for other notices; 109 § lists
documents that must be online (strategy, budget, accounts, rules) but not
minutes. The welfare county act (611/2021) has a matching rule
for the counties; I did not read its text for this survey.

**Arkistolaki 831/1994, 8 §, 12–14 §**: the Kansallisarkisto decides which
records are kept permanently. Council and board minutes are among them. The
duty is to keep them safe, not to publish them or keep them online.

**Tiedonhallintalaki 906/2019, 19 § and 30 §**: from 2022, documents that are
kept permanently must be kept electronically, and paper documents that arrive
must be scanned. The transition rule says older material is kept in the form it
was created in, so there is no duty to digitise the back catalogue.

**Julkisuuslaki 621/1999**: the minutes stay public documents. Anyone may ask
the municipality's archive for a copy of older minutes; the archive may charge
for copies.

So the hard limit on online history is each municipality's own choice of how
long to keep minutes on its publishing site, usually one council term or less.
