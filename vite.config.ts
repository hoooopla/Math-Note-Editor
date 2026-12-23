import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'path';
import {defineConfig, loadEnv, searchForWorkspaceRoot, type Plugin} from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { visualizer } from 'rollup-plugin-visualizer';

const CODEMIRROR_RENDER_AHEAD_SCREENS = 3;
const appVersion = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version as string;

function buildCommit() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/**
 * CodeMirror intentionally keeps its DOM viewport small and does not expose
 * its pixel margin as a public facet. Open embeds are block widgets, so they
 * cannot mount their real nested editors until that viewport reaches them.
 * Keep three screens on either side at rest. Shift up to one screen of
 * that budget toward the direction of travel, leaving room for reversal.
 *
 * Keeping this as a build transform (rather than editing node_modules) makes
 * installs reproducible. The explicit pattern checks fail loudly when a
 * future CodeMirror update changes the relevant viewport implementation.
 */
function addCodeMirrorRenderAhead(source: string) {
  if (source.includes('mathNoteRenderAheadMargin')) return source;

  // Use the same bounds in getViewport and viewportIsAppropriate. A jump
  // goes straight to its destination. Small reversals reuse the recent rows.
  const readingWindow = `let viewHeight = Math.max(1, Math.min(this.editorHeight, this.pixelViewport.bottom - this.pixelViewport.top));
        let mathNoteRenderAheadMargin = Math.max(1000, viewHeight * ${CODEMIRROR_RENDER_AHEAD_SCREENS * 2});
        let mathNoteMarginTop = 0.5 - Math.max(-1/6, Math.min(1/6, bias * 3 / mathNoteRenderAheadMargin));`;
  const replacements: Array<[string, string]> = [
    // Setting editability after attachment forces style work across nested
    // editors. Seed the attribute cache too, so later facet changes still diff.
    ['this.scrollDOM.appendChild(this.contentDOM);',
     `this.scrollDOM.appendChild(this.contentDOM);
        if (config.state) {
            this.contentAttrs.contenteditable = config.state.facet(editable) ? "true" : "false";
            this.contentDOM.setAttribute("contenteditable", this.contentAttrs.contenteditable);
        }`],
    // Carry nonvisual line estimates through CodeMirror's existing height
    // map. The normal measured branch always wins for visible text.
    ['class LineDecoration extends Decoration {',
     'class LineDecoration extends Decoration {\n    get heightRelevant() { return this.spec.noteLineHeight > 0; }'],
    ['return other instanceof LineDecoration &&',
     'return other instanceof LineDecoration && this.spec.noteLineHeight === other.spec.noteLineHeight &&'],
    ['        if (from < to || deco.heightRelevant) {',
     `        if (deco instanceof LineDecoration && deco.heightRelevant) {
            this.ensureLine().noteLineHeight = deco.spec.noteLineHeight;
            return;
        }
        if (from < to || deco.heightRelevant) {`],
    ['Math.max(this.widgetHeight, oracle.heightForLine(this.length - this.collapsed))',
     'Math.max(this.widgetHeight, this.noteLineHeight ?? oracle.heightForLine(this.length - this.collapsed))'],
    // basicMouseSelection measures once before focus and again with the
    // same press after focus. Revealing Markdown between those reads could
    // turn one click into a drag. Later mousemove events still hit-test.
    [
      'function basicMouseSelection(view, event) {',
      'function basicMouseSelection(view, event) {\n    const pressEvent = event;'
    ],
    [
      'let cur = view.posAndSideAtCoords({ x: event.clientX, y: event.clientY }, false), removed;',
      'let cur = event === pressEvent ? start : view.posAndSideAtCoords({ x: event.clientX, y: event.clientY }, false), removed;'
    ],
    [
      '        let viewport = heightChanges.length ? this.mapViewport(this.viewport, update.changes) : this.viewport;',
      '        let viewport = heightChanges.length ? this.mapViewport(this.viewport, update.changes) : this.viewport;\n        if (!update.changes.empty) this.viewport = viewport;'
    ],

    [
      'let marginTop = 0.5 - Math.max(-0.5, Math.min(0.5, bias / 1000 /* VP.Margin */ / 2));',
      `${readingWindow}
        let marginTop = mathNoteMarginTop;`
    ],
    [
      'let viewport = new Viewport(map.lineAt(visibleTop - marginTop * 1000 /* VP.Margin */, QueryType.ByHeight, oracle, 0, 0).from, map.lineAt(visibleBottom + (1 - marginTop) * 1000 /* VP.Margin */, QueryType.ByHeight, oracle, 0, 0).to);',
      `let viewport = new Viewport(map.lineAt(visibleTop - marginTop * mathNoteRenderAheadMargin, QueryType.ByHeight, oracle, 0, 0).from, map.lineAt(visibleBottom + (1 - marginTop) * mathNoteRenderAheadMargin, QueryType.ByHeight, oracle, 0, 0).to);\n        // Keep recent rows slightly longer on short documents. This\n        // hysteresis prevents a measured nested editor from being replaced by\n        // an estimate at the three-screen preparation boundary.\n        let mathNoteRetainDistance = viewHeight * (map.height <= viewHeight * 15 ? 7 : 5);\n        if (this.viewport && this.viewport.to <= map.length && this.viewport.from <= viewport.to && viewport.from <= this.viewport.to) {\n            if (this.viewport.from < viewport.from) {\n                let retainedTop = map.lineAt(this.viewport.from, QueryType.ByPos, oracle, 0, 0).top;\n                if (retainedTop >= visibleTop - mathNoteRetainDistance)\n                    viewport = new Viewport(this.viewport.from, viewport.to);\n            }\n            if (this.viewport.to > viewport.to) {\n                let retainedBottom = map.lineAt(this.viewport.to, QueryType.ByPos, oracle, 0, 0).bottom;\n                if (retainedBottom <= visibleBottom + mathNoteRetainDistance)\n                    viewport = new Viewport(viewport.from, this.viewport.to);\n            }\n        }`
    ],
    [
      'let viewHeight = Math.min(this.editorHeight, this.pixelViewport.bottom - this.pixelViewport.top);\n                let block = map.lineAt(head, QueryType.ByPos, oracle, 0, 0), topPos;',
      'let block = map.lineAt(head, QueryType.ByPos, oracle, 0, 0), topPos;'
    ],
    [
      'viewport = new Viewport(map.lineAt(topPos - 1000 /* VP.Margin */ / 2, QueryType.ByHeight, oracle, 0, 0).from, map.lineAt(topPos + viewHeight + 1000 /* VP.Margin */ / 2, QueryType.ByHeight, oracle, 0, 0).to);',
      'viewport = new Viewport(map.lineAt(topPos - mathNoteRenderAheadMargin / 2, QueryType.ByHeight, oracle, 0, 0).from, map.lineAt(topPos + viewHeight + mathNoteRenderAheadMargin / 2, QueryType.ByHeight, oracle, 0, 0).to);'
    ],
    [
      'let { visibleTop, visibleBottom } = this;\n        return (from == 0 || top <= visibleTop',
      `let { visibleTop, visibleBottom } = this;
        ${readingWindow}
        return (from == 0 || top <= visibleTop`
    ],
    [
      'top <= visibleTop - Math.max(10 /* VP.MinCoverMargin */, Math.min(-bias, 250 /* VP.MaxCoverMargin */)))',
      'top <= visibleTop - Math.max(10 /* VP.MinCoverMargin */, mathNoteMarginTop * mathNoteRenderAheadMargin * 0.72))'
    ],
    [
      'bottom >= visibleBottom + Math.max(10 /* VP.MinCoverMargin */, Math.min(bias, 250 /* VP.MaxCoverMargin */)))',
      'bottom >= visibleBottom + Math.max(10 /* VP.MinCoverMargin */, (1 - mathNoteMarginTop) * mathNoteRenderAheadMargin * 0.72))'
    ],
    [
      '(top > visibleTop - 2 * 1000 /* VP.Margin */ && bottom < visibleBottom + 2 * 1000 /* VP.Margin */);',
      '(top > visibleTop - 2 * mathNoteRenderAheadMargin && bottom < visibleBottom + 2 * mathNoteRenderAheadMargin);'
    ]
  ];

  let patched = source;
  for (const [needle, replacement] of replacements) {
    if (!patched.includes(needle)) {
      throw new Error('The pinned CodeMirror viewport implementation changed; update the three-screen render-ahead transform.');
    }
    patched = patched.replace(needle, replacement);
  }
  return patched;
}

function stabilizeCodeMirrorTextMetrics(source: string) {
  if (source.includes('mathNoteTextMetricsStyle')) return source;
  // Stock CodeMirror samples a short visible line first. With proportional
  // text, moving from a narrow sample to a wide one rebuilds the entire height
  // map and can replace the visible passage without any change to scrollTop.
  const sampleStart = '        let lineMeasure = this.tile.blockTiles(tile => {';
  const sampleEnd = '        // If no workable line exists, force a layout of a measurable element';
  const start = source.indexOf(sampleStart);
  const end = source.indexOf(sampleEnd, start);
  if (start < 0 || end < 0) throw new Error('The pinned CodeMirror text measurement changed.');
  let patched = source.slice(0, start) + source.slice(end).replace(sampleEnd,
    '        // Measure ordinary text consistently, independent of the viewport.');

  const replacements: Array<[string, string]> = [
    ['dummy.style.width = "99999px";', 'dummy.style.width = "max-content";\n        dummy.style.whiteSpace = "nowrap";\n        dummy.style.visibility = "hidden";'],
    ['rect.width / 27', 'rect.width / dummy.textContent.length'],
    ['        let whiteSpace = style.whiteSpace;\n        this.defaultTextDirection',
     `        let whiteSpace = style.whiteSpace;
        const mathNoteTextMetricsStyle = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle,
            style.lineHeight, style.letterSpacing, style.wordSpacing].join("|");
        const mathNoteTypographyChanged = this.mathNoteTextMetricsStyle !== mathNoteTextMetricsStyle;
        this.mathNoteTextMetricsStyle = mathNoteTextMetricsStyle;
        this.mathNoteReflowed = false;
        this.defaultTextDirection`],
    ['        let contentWidth = domRect.width;\n        if (this.contentDOMWidth',
     `        let contentWidth = domRect.width;
        const mathNoteWidthChanged = Math.abs(contentWidth - this.contentDOMWidth) > 1;
        const mathNoteGeometryChanged = mathNoteTypographyChanged || mathNoteWidthChanged;
        if (mathNoteGeometryChanged && contentWidth > 0) refresh = measureContent = true;
        if (this.contentDOMWidth`],
    ['                if (refresh) {\n                    view.docView.minWidth = 0;',
     `                if (mathNoteWidthChanged && oracle.lineWrapping && lineHeight > 0) refresh = true;
                if (refresh) {
                    this.mathNoteReflowed = true;
                    view.docView.minWidth = 0;`],
    ['        let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;',
     '        let { scrollAnchorPos, scrollAnchorHeight } = this.viewState, mathNoteReflowed = false;'],
    ['                let changed = this.viewState.measure();\n                if (!changed && !this.measureRequests.length && this.viewState.scrollTarget == null)',
     `                let changed = this.viewState.measure();
                mathNoteReflowed ||= this.viewState.mathNoteReflowed &&
                    scroll?.classList.contains("outline-tab-panel") && !this.dom.parentElement?.closest(".cm-editor");
                // A reflow can replace the viewport on the first pass and
                // have no new measurements on the second. Keep the old source
                // anchor until the normal compensation path can run.
                if (!changed && !mathNoteReflowed && !this.measureRequests.length && this.viewState.scrollTarget == null)`],
    ['(scroll == this.scrollDOM || this.hasFocus ||\n                                    Math.max(this.inputState.lastWheelEvent',
     '(scroll == this.scrollDOM || this.hasFocus || mathNoteReflowed ||\n                                    Math.max(this.inputState.lastWheelEvent'],
    ['                            this.viewState.scrollTarget = null;\n                            scrollAnchorHeight = -1;',
     '                            this.viewState.scrollTarget = null;\n                            mathNoteReflowed = false;\n                            scrollAnchorHeight = -1;'],
    ['                                scrollAnchorHeight = -1;\n                                continue;\n                            }\n                        }',
     '                                mathNoteReflowed = false;\n                                scrollAnchorHeight = -1;\n                                continue;\n                            }\n                        }']
  ];
  for (const [needle, replacement] of replacements) {
    if (!patched.includes(needle)) throw new Error('The pinned CodeMirror reading layout changed.');
    patched = patched.replace(needle, replacement);
  }
  return patched;
}

// style-mod rewrites the document stylesheet even when all modules are
// already installed. Keep its ordering, nonce and reattachment logic intact.
function skipIdenticalEditorStyles(source: string) {
  const write = 'this.styleTag.textContent = text';
  if (!source.includes(write)) throw new Error('Check style-mod stylesheet update after dependency change.');
  return source.replace(write, 'if (this.styleTag.textContent !== text) ' + write);
}

function codeMirrorRenderAheadPlugin(): Plugin {
  const isCodeMirrorView = (id: string) => id.split('?')[0].replaceAll('\\', '/').endsWith('/@codemirror/view/dist/index.js');
  return {
    name: 'math-note-codemirror-render-ahead',
    enforce: 'pre',
    transform(code, id) {
      if (id.split('?')[0].replaceAll('\\', '/').endsWith('/style-mod/src/style-mod.js'))
        return { code: skipIdenticalEditorStyles(code), map: null };
      if (!isCodeMirrorView(id)) return null;
      return { code: stabilizeCodeMirrorTextMetrics(addCodeMirrorRenderAhead(code)), map: null };
    }
  };
}

function codeMirrorRenderAheadEsbuildPlugin() {
  return {
    name: 'math-note-codemirror-render-ahead',
    setup(build: { onLoad: (options: { filter: RegExp }, callback: (args: { path: string }) => Promise<{ contents: string; loader: 'js' }>) => void }) {
      build.onLoad({ filter: /style-mod[\\/]src[\\/]style-mod\.js$/ }, async args => ({
        contents: skipIdenticalEditorStyles(await fs.promises.readFile(args.path, 'utf8')),
        loader: 'js'
      }));
      build.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, async args => ({
        contents: stabilizeCodeMirrorTextMetrics(addCodeMirrorRenderAhead(await fs.promises.readFile(args.path, 'utf8'))),
        loader: 'js'
      }));
    }
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const base = env.VITE_BASE_PATH || '/';
  const isProductionBuild = mode === 'production';
  return {
    base,
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __BUILD_COMMIT__: JSON.stringify(isProductionBuild ? buildCommit() : ''),
      __BUILD_TIME__: JSON.stringify(isProductionBuild ? new Date().toISOString() : '')
    },
    plugins: [
      codeMirrorRenderAheadPlugin(),
      react(), 
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        devOptions: {
          // The disposable test server must not register a persistent worker:
          // it would otherwise serve yesterday's editor after a reload.
          enabled: !process.argv.includes('--test-mode')
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,json}'],
          // The diagram engine is large and loaded only when a TikZ diagram is
          // visible. Cache it on first use instead of adding 7 MB to every
          // PWA installation.
          globIgnores: ['**/vendor/tikzjax.js'],
          runtimeCaching: [{
            urlPattern: ({ url }) => url.pathname.endsWith('/vendor/tikzjax.js'),
            handler: 'CacheFirst',
            options: { cacheName: 'math-note-tikzjax-v1', expiration: { maxEntries: 2 } }
          }, {
            urlPattern: ({ url }) => url.pathname.includes('/vendor/bakoma/fonts/') && url.pathname.endsWith('.ttf'),
            handler: 'CacheFirst',
            options: { cacheName: 'math-note-bakoma-v1', expiration: { maxEntries: 140 } }
          }],
        },
        manifest: {
          name: 'Math Note Editor',
          short_name: 'MathNotes',
          description: 'A mathematical note taking app.',
          theme_color: '#0f1115',
          background_color: '#0f1115',
          display: 'standalone',
          start_url: base,
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png'
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable'
            }
          ]
        }
      }),
      env.VITE_BUNDLE_ANALYZE === 'true' && visualizer({
        filename: 'bundle-report.html',
        template: 'treemap',
        gzipSize: true,
        brotliSize: true,
        open: false
      })
    ].filter(Boolean),
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom']
    },
    optimizeDeps: {
      // The render-ahead transform is an in-memory dependency transform, so
      // Vite's lockfile-only cache key cannot tell when it changes. Rebuild the
      // optimized dependency on server start to guarantee dev/test parity with
      // the production bundle.
      force: true,
      esbuildOptions: {
        plugins: [codeMirrorRenderAheadEsbuildPlugin()]
      }
    },
    server: {
      // Linked node_modules in a worktree resolves outside the checkout.
      // Permit that dependency directory so KaTeX fonts use their real metrics.
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), fs.realpathSync(path.resolve(__dirname, 'node_modules'))] },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // File watching is disabled for workspace data to avoid reloads during saves.
      watch: { ignored: ['**/blocks/**', '**/macros.json', '**/.playwright-results/**', '**/dist/**', '**/desktop-server/**', '**/dev-dist/**'] },
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
