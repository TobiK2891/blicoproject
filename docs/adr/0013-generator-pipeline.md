# 13. Generator pipeline: noise, erosion, hydrology

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The goal is a realistic landscape: valleys with floors, connected ridge lines,
rivers that plausibly run where they run, lakes where water would actually stand.
Layered noise alone cannot do this. However many octaves and however much warping,
fBm produces a cloudy surface — it has no memory of water having flowed over it,
so it has no valley floors, no drainage network and no sediment plains.

Since ADR 0009 gives us a raster, the standard tools become available.

## Decision

Six stages. `terrain/generate.ts` drives them.

**1. Base elevation** (`base.ts`) — a warped, percentile-normalized continental
field (ADR 0011), then:

- a **gentle** quadratic plain rising inland from the waterline;
- **ridged multifractal** mountains, gated to the continental interior;
- surface detail, faded out at the waterline.

**2. Hydraulic erosion** (`erosion.ts`) — particle-based. Droplets roll downhill
under inertia, pick up sediment on steep ground and drop it where the slope
flattens. Summed over hundreds of thousands of droplets this produces exactly what
noise cannot: V-cut valleys, connected ridges, alluvial fans, sediment plains.

**3–6. Hydrology, biomes, navigation, spawns** — see ADRs 0014, 0007. Priority-Flood
depression filling, D8 flow directions, flow accumulation, then rivers and lakes
extracted from the flow field.

### Two amplitude invariants

Both were found by measurement, and both are the difference between a playable map
and an unplayable one.

**Mountains come from the ridge layer, not from the landmass.** The first version
had the continental profile climb to `reliefHeight`. On a 4 km map the continental
wavelength is only ~2.5 km, so the landmass itself rose 700 m over ~1200 m of
ground — slope 0.58, at the walkability limit before a single mountain was added.
Measured: **10 % of land walkable**. The plain now reaches ~0.3 × relief and all
steep terrain comes from the gated ridge layer. Measured after: **83–88 %**.

**Amplitude scales with wavelength.** Slope is amplitude over wavelength, so when a
wavelength is capped to fit a small map its amplitude must be scaled by the same
factor or the terrain gets steeper as maps get smaller. Ridges and the warp scale
fully; the continental plain scales by the **square root**, because it also has to
give the landmass body — at full scaling a small map came out with 46 m of relief,
a mudflat that erosion then ground back into the sea.

### Erosion needs a base level

Rivers grade to the sea they drain into; they cannot cut below it. Without that,
droplets keep grinding coastal ground until it drops under water, and a high
droplet count **dissolves the landmass**: at intensity 0.6 the small footprint kept
3 % of its land. Erosion now fades out over the last 25 m above sea level.
Deposition is deliberately not damped, so material still piles into coastal deltas.

### The split that makes sculpting usable

`generateBase` runs the expensive, override-independent work (noise + erosion) and
its result is cached. `analyse` runs everything that depends on the painted
overrides. A brush stroke therefore re-runs `analyse` alone — tens of milliseconds
to about a second — instead of re-eroding the whole map.

## Consequences

Measured on default parameters at erosion intensity 0.25, median of three seeds:

| Map | Land | Walkable | Rivers | Spawns | Bake | Time |
| --- | --- | --- | --- | --- | --- | --- |
| 4 km (257²) | 25 % | 88 % | 5 | 4 @ 700 m | 129 KiB | ~0.1 s |
| 8 km (513²) | 27 % | 88 % | 2 | 4 @ 1500 m | 514 KiB | ~0.4 s |
| 16 km (1025²) | 36 % | 83 % | 24 | 4 @ 2900 m | 2052 KiB | ~2 s |

- Erosion dominates the runtime, which is why generation runs in a Web Worker with
  staged progress.
- These figures are guarded by `budget.test.ts` rather than remembered. Every
  defect above was caught by it.

## Known limitations

- **Lakes are rare** (0–1 per map at default settings). Erosion's deposition pass
  fills most pits, and fluvial processes do not create lakes — glaciation and
  tectonics do. A dedicated basin component would be the honest fix.
- No thermal erosion (scree slopes) and no coastal erosion (sea cliffs, spits).
- Erosion is single-threaded CPU. A GPU or multi-worker path is available if wanted;
  ADR 0004 explicitly permits it.
