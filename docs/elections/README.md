# Election results

[seats.csv](seats.csv) has the seats each party won in every election of a
council, as far back as the sources go. The site draws it as each council's
seat history (`site/src/render/seat-history.ts`). How it is made and where
each number is from: [pipeline/election_history.py](../../pipeline/election_history.py).

| Council | Elections | Source |
|---|---|---|
| Eduskunta | 1907-2023 | Statistics Finland from 1945, Wikipedia before (checked: 200 seats each) |
| Helsinki, Espoo, Tampere | 1976-2025 | Statistics Finland table 14z7, `just elections fetch` |

```
just elections fetch    # the pilot cities from Statistics Finland into the CSV (network)
just elections          # the CSV into the database (just pipeline runs it)
```
