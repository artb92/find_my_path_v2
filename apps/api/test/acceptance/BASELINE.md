# Baseline scores

`pnpm test:acceptance` on 30 December 2026, BRouter 1.7.10, 4 cores, one request at a time, no local language model. The new engine has to beat these.

| Requests | Median | Slowest | Busy roads | Unpaved | Repeated roads |
| --- | --- | --- | --- | --- | --- |
| Loops (29) | 4.1 s | 8.5 s | 35% | 2% | 21% |
| Loops with climbing asked (14) | 6.5 s | 8.5 s | 36% | 1% | 39% |
| From A to B (6) | 1.8 s | 5.5 s | 42% | 0% | 0% |

New requests (40): 0 read in full, 31 with a warning, 9 misread without one.
