# How SafePath scores a route

This is the document to read before tuning anything. All numbers referenced here live in one file:
[`packages/scoring/src/config.ts`](../packages/scoring/src/config.ts).

## The pipeline

```
SegmentFeatures (raw evidence, ~50–100 m)
  └─ 6 factor scores (0–100 each) + 6 confidences (0–1 each)
       └─ weighted by the time-of-day profile → segment score + segment confidence
            └─ length-weighted mean over the route
                 − single-worst-stretch penalty
                 − detour penalty (vs. the fastest candidate)
                      └─ effectiveScore → rank → Safest / Balanced / Fastest
```

Everything is pure: no clock, no randomness, no I/O. `resolveTimeOfDay(date, timeZone)` is the only place
time enters, and the caller supplies the date.

## The six factors

| Factor | What it measures | Inputs | Missing-data behaviour |
| --- | --- | --- | --- |
| `lighting` | Is the stretch lit? | OSM `lit` tag, mapped lamp density per 100 m, verified broken-light reports | neutral 50, confidence 0.25 |
| `activity` | Are there open businesses/public places now? | POIs per 100 m, filtered by opening hours when known | neutral 50, confidence 0.25 |
| `footfall` | Is anyone likely to be around? | road class, transit stops within ~200 m, POI density | road class is always available → 0.55 confidence |
| `incidents` | Past incidents nearby, decayed by age | incident list with severity, age, source | neutral 50, confidence 0.25 |
| `isolation` | Would no one see or hear you? | distance to a through-traffic road, dead end, park/construction, path-like road class | pulled halfway to neutral, confidence 0.35–0.45 |
| `safeSpots` | How far to somewhere you can get help? | nearest police / hospital / pharmacy / petrol pump / 24×7 shop | neutral 50, confidence 0.25 |

**Key rule: missing data never lowers a score — it lowers confidence.** A `null` input returns the neutral
score with a low confidence, and confidence is reported to the user as High / Medium / Low.
The one nuance is `isolation`: when its dominant signal (distance to a main road) is missing, the remaining
evidence is blended 50/50 with neutral, because "no bad signal observed" is not the same as "not isolated".

Note the distinction between `incidents: null` (no data → neutral 50) and `incidents: []` (data exists, and
nothing was recorded → score 100). That difference is deliberate.

## Weights by time of day

Weights sum to 1 per profile and are validated at import time.

| Factor | Day (06:00–17:59) | Evening (18:00–21:59) | Late night (22:00–05:59) |
| --- | --- | --- | --- |
| lighting | 0.10 | 0.22 | **0.32** |
| activity (open shops) | 0.20 | 0.18 | 0.08 |
| footfall | 0.25 | 0.20 | 0.12 |
| incidents | 0.20 | 0.20 | 0.22 |
| isolation | 0.10 | 0.15 | **0.20** |
| safeSpots | 0.15 | 0.05 | 0.06 |

Rationale, briefly:

- **Lighting and isolation dominate at night.** An unlit but busy stretch in daylight is fine; at 23:00 the
  same stretch is the main risk. The engine therefore changes *weights*, not raw observations, so a route's
  score moves with the clock without pretending the street changed.
- **Footfall outranks shops by day** because passing traffic and pedestrians signal "someone would notice".
  Shops matter most in the evening, when their shutters are still up.
- **Safe spots drop after dark** and this is a known limitation: the data knows *where* a police station or
  pharmacy is, not whether it is open. Rather than overclaim, we shift weight to lighting and isolation.
  An "open now" safe-spot dataset is the highest-value data upgrade for Phase 2.

## Calibration inside each factor

- **Lighting**: `lit=yes` → 92, `lit=no` → 12. With a lamp density observation, the tag is blended 70/30
  with a lamp-based score (`15…90` between 0 and 0.8 lamps per 100 m). Each verified broken-light report
  removes 12 points, capped at 36.
- **Activity**: linear from 15 at zero density to 92 at 2.5 open places per 100 m.
- **Footfall**: road-class table (`primary` 88 … `path` 22, `other` 50), plus up to +16 for transit stops
  and +12 scaled by POI density.
- **Incidents**: `weight = severity × 0.5^(daysAgo / 180)`. Total weight saturates at 0.9, so
  `score = 100 × (1 − min(0.9, Σweight))` — a fresh severity-1 incident yields 10, never 0.
- **Isolation**: starts at 100 and subtracts up to 40 for distance from a main road (free under 40 m,
  full at 250 m), 15 for a dead end, 10 for parks/construction, and 20/10/5 for `path`/`footway`/`service`.
- **Safe spots**: 95 at ≤150 m, falling linearly to 18 at ≥1200 m.

## Route aggregation

1. **Length-weighted mean** of segment scores — a 400 m bad stretch counts more than a 40 m one.
2. **Worst-stretch penalty**: if the lowest segment is below `criticalScore = 35`, subtract up to 15 points,
   scaled by how far below it is. A single dark lane should be able to sink an otherwise good route, but not
   erase it — and the UI names the stretch.
3. **Detour penalty**: routes longer than 1.4× the fastest lose 60 points per 1.0 of excess ratio, capped at
   25. A 60%-longer route loses 12 points, so a marginal safety gain does not justify a big detour.
4. **Ranking** uses `effectiveScore`. Labels: `safest` = highest `effectiveScore`, `fastest` = lowest
   duration, `balanced` = best remaining, `alternative` = a third route when the safest route is *also* the
   quickest. A route is never labelled `fastest` unless it actually is: misstating travel time would be a
   safety-relevant lie. Ties break on duration, then route id, so output is deterministic.

## Confidence

Route confidence is the length-weighted mean of segment confidences (each itself a weighted mean of factor
confidences). `≥ 0.72` → High, `≥ 0.45` → Medium, otherwise Low. The API should refuse to label a route
"Safest" in the UI without also showing this level.

### Scores are relative, within one time of day

A 93 at 02:00 does not mean the street is safer than at 13:00. The same evidence is re-weighted, so a fully
lit route can score slightly *higher* at night: night weights reward exactly the things it does well. Compare
routes against each other at the same time of day; never compare a night score with a day score as if they
shared a scale. The UI copy should say "safest of these three right now", not "93% safe".

`incidents: []` scoring 100 is deliberate but weak evidence (confidence 0.45): "nothing recorded" is not
"nothing happens". The confidence badge is what carries that caveat to the user.

## How to tune

1. Edit only `packages/scoring/src/config.ts` (weights or calibration). Keep each profile summing to 1;
   `validateConfig` runs on import and throws on a bad edit.
2. Bump `version` so stored route scores can be traced to the weights that produced them.
3. `npm test` — `config.test.ts` asserts the night/day weight relationship, and the route/rank tests assert
   the ranking behaviour you must not break.
4. Before a public pilot, re-tune with local input (women's-safety groups, police advisory data) and record
   the change in this file.

## What this model does not do (yet)

- It cannot see whether a police station, shop or pharmacy is **open right now** (only OSM opening hours,
  often missing).
- It does not model *who* is on the street, only proxies for how many.
- It scores walking/foot segments; it has no opinion on vehicle safety (Phase 3 ride-sharing covers that).
- Sample incidents are priced as weak evidence (`confidence 0.3`) until real data replaces them.
