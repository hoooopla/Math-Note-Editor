# 1.2.3 release checks

Use temporary workspaces for automated tests. Never point test fixture or reset
commands at a personal workspace. Browser tests allocate disposable folders;
desktop smoke tests also allocate a separate user profile.

## Automated checks

On pushes to main, shared Linux verification gates both Pages and desktop packaging.
Pages deploys the tested static artifact independently of desktop runner availability.
Pull requests and manual runs verify and package without deploying. The full browser
suite runs on Linux. Windows and macOS retain disk, security, production Chromium,
and native desktop checks.

To check the Pages build locally from the project root, run

```sh
VITE_BASE_PATH=/Math-Note-Editor/ VITE_ENABLE_GOOGLE_DRIVE=true npm run build
node scripts/smoke-pages.mjs
```

This replaces `dist` with the Pages build. Run `npm run build:desktop` before
packaging locally.

### Full local checks

```sh
npm ci
npx playwright install chromium webkit
npm run lint
npm audit --audit-level=high
npm run test:security
npm run test:atomic-saves
npm run test:prefetch
npm run test:syntax
npm run test:e2e
npm run test:real-workspace
npm run build:desktop
npm run test:release
npm run test:desktop-server
npm run test:desktop-security
npm run desktop:pack
npm run test:packaged-desktop
```

The ordinary browser suite excludes `@stress` benchmarks. Run the large-note
measurements separately using `PERFORMANCE_TESTING.md`; avoid measuring timings
while another browser or packaged-app test is consuming CPU. Production recovery
tests deliberately fail real hashed JS/CSS downloads and hold/fail saves. The
packaged smoke checks the actual app binary, not just Electron launched from
source.

The disk-backed suite builds and serves the production client against a real
temporary workspace. This also avoids sharing Vite's development dependency
cache between differently configured test servers. Run development suites
sequentially when they share one checkout; changing the HTTP port alone does not
isolate that cache.

## Checks requiring another platform or manual interaction

- Windows and Linux: complete the desktop CI matrix, then install and launch the
  generated installer on each target OS. Check workspace selection, edits, save
  on close, reopening, native menu undo/redo, and diagrams.
- macOS: verify signing/notarization and opening a downloaded installer through
  Gatekeeper. An unsigned local unpacked smoke is not this check.
- Safari and iOS: verify local/Drive workspace opening, reading scroll, expanding
  nested notes, pencil/edit transitions, selection, explanations, and resume.
  On an iPhone, scroll through a long note with wrapped math and expanded
  references. Check slow drags, flick momentum, reversal, and rotation against
  visible headings. The production WebKit check scripts scroll steps in a phone
  viewport. Physical Safari exercises the native gesture and browser toolbar.
- VoiceOver or another screen reader: check accessible names, reading order,
  focus restoration, dialog trapping, outline navigation, and math explanations.
  Automated keyboard tests do not validate spoken output.
- Browser/PWA upgrade: open an older installed version, publish the candidate to
  a staging location, then verify offline/online update, pending-save handling,
  panel retry, and reload. Production tests block service workers for isolation.

The supplementary local WebKit 26.5 probe on 2026-11-29 passed 39 of 46 checks
covering mobile reading, headings, dialogs, and explanation keyboard interaction.
Five failures involved returning focus after closing a dialog; two involved
heading Enter/Backspace or resuming editor input from an explanation. These are
unresolved compatibility findings. Compare with the previous version and verify
them in native Safari before claiming Safari compatibility; this probe does not
establish that 1.2.0 introduced them.

## Dependency review

The compatible 1.2.0 updates address the reported high/critical findings. Keep
checking the current audit report rather than assuming a past result remains
valid. Two classes require separate review before a broad public release:

- KaTeX 0.16.x has a low-severity inherited-option/prototype-pollution advisory.
  Exploitation requires a separate source of prototype pollution; the advisory
  does not say KaTeX introduces that pollution. The upstream fix starts at
  0.18.2. Upgrading across the 0.x minor boundary needs math rendering, error
  recovery, tooltip geometry, and visual comparison tests; the release preparation
  does not silently make that renderer change.
  [Upstream advisory](https://github.com/advisories/GHSA-238p-pmpm-9mq7).
- Moderate glob/minimatch findings remain in build/packaging tools. The suggested
  automatic forced fixes downgrade major tools. Review patched upstream versions
  and their compatibility rather than applying `npm audit fix --force`.

Do not describe these local checks as proof that installers, native mobile
browsers, screen readers, or all deployment upgrades have passed.
