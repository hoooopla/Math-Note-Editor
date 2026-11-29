# Performance checks

The November 28, 2026 conservative parsing/subscription optimization was compared
with a saved production build from immediately before the change. Both clients
used the same isolated server and 4× synthetic fixtures in local Chromium.
Reading/editing baseline samples were interleaved with candidate samples; the
accepted narrower cache was then measured three times. Values below are medians
of three runs, not performance guarantees on other devices.

| Measure | Before | Accepted change |
| --- | ---: | ---: |
| Math-note bulk typing and paint | 1,639 ms | 1,469 ms |
| Single-key paint | 100 ms | 90 ms |
| Outline ready, 37 visible items | 823 ms | 374 ms |
| Open-tabs find ready | 841 ms | 851 ms |
| Five-screen reading p95 frame interval | 21.4 ms | 22.3 ms |
| Rapid repeated-embed sweep p95 | 284.4 ms | 282.2 ms |
| Rapid distinct-embed sweep p95 | 211.3 ms | 211.4 ms |

Reading p95 ranges overlapped (21.4–22.9 ms before, 21.2–22.8 ms after), with
zero painted loading frames in every five-screen reading run. The rapid sweep
remains costly; its median long-task counts were unchanged at 17 repeated/13
distinct, and median painted-loading counts remained 0/1. These measurements
support faster editing and outline readiness, not a faster rendering strategy.
A wider multi-document parse cache was rejected after it increased repeated
sweep long tasks. The accepted cache reuses only consecutive reads of one
source, capped at 500,000 characters and 2,048 links, and clears on workspace
reset. Each caller receives independent mutable link records.
The final complete production-suite run measured 1,469 ms bulk typing, 372 ms
outline readiness, and 102 ms single-key paint. The latter overlaps baseline
values, so single-key improvement is not consistent across test contexts; the
clearest repeated gains are bulk typing and outline readiness.

To compare visuals, build and save the original `dist` outside the repository.
Set `MATH_NOTE_DIST_DIR` to that directory and `PERFORMANCE_SNAPSHOT_DIR` to a
temporary snapshot directory, then run the performance configuration with
`--grep 'preserves rendered' --update-snapshots`. Build the revision, omit
`MATH_NOTE_DIST_DIR`, and rerun without `--update-snapshots`. The desktop/phone
test requires zero differing pixels in six settled reading, explanation, and
metadata screenshots, and checks double-click metadata editing and durable
typing. It waits for sustained geometry stability because the original build
can capture transient nested-height reservations before settling. Without a
snapshot directory, those comparison-only cases are skipped.

`npm run test:perf:browser` builds the production web app and runs the synthetic performance scenarios in an isolated in-memory workspace. `STRESS_SCALE=1` is the default; values 2–4 multiply the generated note sizes. The existing `npm run test:stress:browser` and `npm run test:stress:desktop` continue to check large paste, deletion, and save behavior.

The browser suite reports `Performance mixed`, `Performance repeated vs distinct`, and `Performance math edit` in the test log and attaches `performance-metrics` JSON to each Playwright result. GitHub's **Isolated large-note stress tests** workflow uploads `.playwright-results` as artifacts. All fixture notes have labels under `test:performance/`; no personal workspace is used. The mixed note is compared with the same note with its embeds closed, a math-only note, and a plain-text note. The repeated-versus-distinct test compares three alternating, fresh-browser runs of the same root note with either one repeatedly expanded proof or separate proof blocks. Every proof has the same character count and number of math expressions; the distinct root differs by only three label characters per reference. The nested lemma and diagram remain shared in both cases.

For the in-memory outline cache, run `npx tsx scripts/benchmark-outline.mjs`. It reports the median time for 30 cold parses and 30 repeated outline builds, with five samples. The browser outline test reports first-layer and expanded-outline readiness separately. Its default filters show ten items and open-tabs search shows four proof occurrences in the distinct-note fixture.

The suite also reports `Performance reading scroll` for a five-screen scroll, and `Performance outline/find` for section and open-tabs query readiness in a distinct-embed note.

For CPU attribution, build with `npm run build -- --sourcemap`, then run the
performance suite with `PROFILE_PERFORMANCE=true`. The mixed-scroll, reading,
and math-edit scenarios save `.cpuprofile` files in their test output folders
and attach them to the report. Load a profile in Chrome DevTools' Performance
panel (or JavaScript Profiler) alongside the matching build's source maps.
Sampling adds overhead, so use a separate run without this flag for timings.
The whole-note sweep recalculates its destination each frame as nested bodies
grow; earlier measurements that fixed the initial destination did not always
reach the final content and are not directly comparable.

The November 28, 2026 local 4× profiles put the largest named scroll costs in
CodeMirror measurement and native DOM/layout calls. Math-edit samples also
identified embedded-link parsing and live math decorations. This identifies
where to investigate next; it does not prove that removing any one call would
produce an equivalent speedup. The rendering strategy remains in place.

Browser recovery now writes one draft per note. Its regression benchmark uses
40 drafts of 20,000 characters and 30 updates, comparing the old map rewrite
with the same updates through the current API. In the local run it wrote
24,107,540 versus 602,090 characters (about 40× less). Median storage operation
time was 1.4 ms versus below the browser timer resolution. These are draft
storage measurements, not an editor input-latency comparison.

All-notes search scans four source bodies at a time and retains up to 1,000
compact results. Its separate source reuse cache has an estimated UTF-16 budget
of 4 MiB and at most 256 entries; oversized bodies are not admitted. This budget
does not include active editors, the outline/Open-tabs source cache, or the four
in-flight bodies. Query refinement reuses recent sources, but a complete scan
larger than the cache can still reread notes. The regression fixture extracts
1,000 results from about 9 MB of source into under 400 KB of serialized result
data. That checks retained result representation, not total browser heap size.

Two regression scenarios check the prefetch limits: a branching note must bound background body loads, and a delayed source response must not resume traversal after the outline closes and reopens. The content-find browser suite also checks both update races: an old body response after a metadata event, and a newer body response before that event. These use only isolated test workspaces.

| Metric | Meaning |
| --- | --- |
| `shellMs` | Cold navigation until the test-mode app shell is visible. |
| `firstContentMs` | Selecting a cold note until its first content paints. |
| `firstMathMs` | Selecting that note until visible KaTeX paints. |
| `medianOpenMathMs` | Median of three fresh-browser selections until the repeated or distinct note's first visible KaTeX paints; includes the search action. |
| `scroll.<kind>.frameMedianMs`, `frameP95Ms`, `frameMaxMs` | Frame intervals during a 48-frame scroll through each note. Higher values indicate visible pauses. |
| `scroll.<kind>.probeWorkP95Ms` | Time spent in the benchmark's own scroll assignment and visibility probe; compare with frame delays to assess observer overhead. |
| `scroll.<kind>.longTaskCount`, `longTaskMaxMs` | Main-thread tasks over 50 ms observed during the scroll. |
| `medianP95Ms`, `medianLongTaskCount` | Median of three independent scroll runs for the repeated-versus-distinct fixture. Individual runs remain in the attached JSON. |
| `visibleLoadingFrames` | Loading placeholders detected immediately after each scroll assignment, before paint. |
| `paintedLoadingFrames` | Loading placeholders still visible after the next frame has painted. |
| `outlineReadyMs`, `outlineItems` | Time after opening the outline until all distinct embedded sections are listed, and the final section count. |
| `findReadyMs` | Time after entering an open-tabs query until all 16 nested proof matches appear. |
| `diagramReadyMs` | Wait after reaching the nested proof for its TikZ image to appear. |
| `enterNestedMs` | Clicking the nested editor until it activates and paints. |
| `bulkTypePaintMs`, `singleKeyPaintMs` | Whole insertion and one keypress until the editor paints. |
| `saveMs` | Blur until the server returns the exact edited content. |
| `switchTabMs` | Search selection until the destination note paints. |

These are end-to-end timings, so they include automation and scheduling overhead. Compare the same metric, scale, OS, and browser across runs; do not compare raw values from different GitHub runner types. The test asserts correct content, durable saving, and no renderer crash, but has no strict speed threshold until a baseline is collected. A green run alone does not prove mobile Safari scrolling is fast; check that on a physical device.

At 4× scale, the repeated expanded proof embeds produce noticeably longer scroll frames than the otherwise identical closed-embed note. The `distanceFromBottomPx` metric can grow during that scroll because nested editors add measured height after the benchmark starts; it is diagnostic data, not a pass/fail assertion.

To inspect the synthetic notes locally, start `npm run dev:test -- --port 3100`, then run `npm run seed:test-performance`. The seeder refuses to write to a server without in-memory test mode. Search for **Performance long note**, **Performance unique embeds**, **Performance closed embeds**, **Performance math note**, or **Performance plain note**. The preview fixture lasts until that test server stops.
