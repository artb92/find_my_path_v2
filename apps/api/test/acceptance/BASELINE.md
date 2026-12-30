# Baseline scores

`pnpm test:acceptance` on 30 December 2026, BRouter 1.7.10, 4 cores, one request at a time, no local language model. A new engine has to beat the "after" rows.

"After" uses BRouter's traffic setting for road and trekking bikes, and its gravel profile for gravel bikes. It also has three more loops than "before", all with climbing asked or a flat ride.

| Requests | Median | Slowest | Busy roads | Unpaved | Repeated roads |
| --- | --- | --- | --- | --- | --- |
| Loops, before (29) | 4.1 s | 8.5 s | 35% | 2% | 21% |
| Loops, after (32) | 4.0 s | 8.6 s | 15% | 6% | 19% |
| Loops with climbing asked, before (14) | 6.5 s | 8.5 s | 36% | 1% | 39% |
| Loops with climbing asked, after (17) | 6.4 s | 8.6 s | 18% | 4% | 32% |
| From A to B, before (6) | 1.8 s | 5.5 s | 42% | 0% | 0% |
| From A to B, after (6) | 2.1 s | 5.4 s | 10% | 2% | 0% |

New requests (40): 0 read in full, 31 with a warning, 9 misread without one.
