export const TIKZ_LIBRARIES = [
    'arrows', 'arrows.meta', 'positioning', 'calc', 'fit', 'backgrounds',
    'shapes.geometric', 'shapes.misc', 'decorations.pathreplacing',
    'decorations.markings', 'patterns', 'matrix', 'quotes', 'angles',
    'intersections', 'trees'
] as const;

function withoutComments(source: string) {
    return source.replace(/\\[\s\S]|%[^\r\n]*/g, token => token.startsWith('%') ? '' : token);
}

/** One display diagram, optionally preceded by library declarations. The
 * preamble is kept separate so libraries load before the document begins. */
export function parseTikzMath(source: string) {
    let body = withoutComments(source).trim();
    const libraries: string[] = [];
    while (body.startsWith('\\usetikzlibrary')) {
        const declaration = /^\\usetikzlibrary\s*\{([^{}]*)\}/.exec(body);
        if (!declaration) return null;
        libraries.push(...declaration[1].split(',').map(name => name.trim()).filter(Boolean));
        body = body.slice(declaration[0].length).trimStart();
    }
    const environment = /^\\begin\{(tikzcd|tikzpicture)\}/.exec(body)?.[1] as 'tikzcd' | 'tikzpicture' | undefined;
    if (!environment || !body.endsWith(`\\end{${environment}}`)) return null;
    return { environment, body, libraries: [...new Set(libraries)] };
}

export function isTikzMath(source: string) { return parseTikzMath(source) !== null; }
export function isTikzCdMath(source: string) { return parseTikzMath(source)?.environment === 'tikzcd'; }

/** Translate the string expansions shared with KaTeX into TeX definitions. */
export function tikzMacroDefinitions(macros: Record<string, string>): string {
    const definitions: string[] = [];
    for (const [name, body] of Object.entries(macros).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        if (!/^\\[A-Za-z]+$/.test(name) || typeof body !== 'string' || body.length > 10_000) continue;
        let depth = 0;
        let argumentsUsed = 0;
        let valid = true;
        for (let i = 0; i < body.length; i++) {
            if (body[i] === '\\' && i + 1 < body.length) {
                i++;
            } else if (body[i] === '{') {
                depth++;
            } else if (body[i] === '}') {
                if (--depth < 0) valid = false;
            } else if (body[i] === '%') {
                valid = false;
            } else if (body[i] === '#') {
                const next = body[++i];
                if (next !== '#') {
                    if (!next || !/[1-9]/.test(next)) valid = false;
                    else argumentsUsed = Math.max(argumentsUsed, Number(next));
                }
            }
        }
        if (!valid || depth !== 0) continue;
        const parameters = Array.from({ length: argumentsUsed }, (_, index) => `#${index + 1}`).join('');
        definitions.push(`\\def${name}${parameters}{${body}}`);
    }
    const result = definitions.join('\n');
    if (result.length > 50_000) throw new Error('Diagram macros are too large.');
    return result;
}

type Pending = { id: number; source: string; libraries: string[]; environment: 'tikzcd' | 'tikzpicture'; macroDefinitions: string; cacheKey: string; signal?: AbortSignal; onAbort?: () => void;
    resolve: (value: string) => void; reject: (error: Error) => void };
const results = new Map<string, string>();
const MAX_RESULTS = 64;
const fontData = new Map<string, Promise<string>>();
let frame: HTMLIFrameElement | undefined;
let ready = false;
let sequence = 0;
let active: Pending | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const queue: Pending[] = [];

function embeddedFont(family: string) {
    let pending = fontData.get(family);
    if (!pending) {
        pending = (async () => {
            const response = await fetch(`${import.meta.env.BASE_URL}vendor/bakoma/fonts/${family}.ttf`);
            if (!response.ok) throw new Error(`Missing TeX font: ${family}`);
            const bytes = new Uint8Array(await response.arrayBuffer());
            let binary = '';
            for (let offset = 0; offset < bytes.length; offset += 8192) {
                binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
            }
            return btoa(binary);
        })().catch(error => {
            fontData.delete(family);
            throw error;
        });
        fontData.set(family, pending);
    }
    return pending;
}

async function selfContainedSvg(svg: string) {
    // Some TeX-driver features compile but emit references to absent SVG
    // definitions (notably patterned fills). Never present that as a complete
    // drawing: the missing region can carry mathematical meaning.
    const ids = new Set([...svg.matchAll(/\bid=(["'])([^"']+)\1/g)].map(match => match[2]));
    const references = [
        ...[...svg.matchAll(/\b(?:xlink:)?href=(["'])#([^"']+)\1/g)].map(match => match[2]),
        ...[...svg.matchAll(/url\(\s*["']?#([^\s)'";]+)/g)].map(match => match[1])
    ];
    if (references.some(id => !ids.has(id))) {
        throw new Error('The bundled renderer cannot preserve this SVG feature (a pattern, marker, or other referenced shape). Simplify the drawing; no incomplete image is shown.');
    }
    const families = [...new Set([...svg.matchAll(/font-family=(["'])([a-z0-9]+)\1/gi)]
        .map(match => match[2].toLowerCase()))]
        .filter(family => /^(?:cm|eu|msa|msb)[a-z0-9]+$/.test(family));
    const faces = await Promise.all(families.map(async family =>
        `@font-face{font-family:${family};src:url(data:font/ttf;base64,${await embeddedFont(family)}) format('truetype')}`));
    const opening = svg.indexOf('>');
    if (!svg.trimStart().startsWith('<svg') || opening < 0) throw new Error('Diagram renderer returned invalid SVG.');
    const style = faces.length ? `<style>${faces.join('')}</style>` : '';
    return svg.slice(0, opening + 1) + style + svg.slice(opening + 1);
}

async function finish(error?: Error, svg?: string) {
    const job = active;
    active = undefined;
    clearTimeout(timer);
    if (!job) return;
    if (job.signal && job.onAbort) job.signal.removeEventListener('abort', job.onAbort);
    try {
        if (job.signal?.aborted) return;
        if (error || !svg) throw error ?? new Error('Diagram renderer returned no image.');
        svg = await selfContainedSvg(svg);
        if (job.signal?.aborted) return;
        // Match the app's dark math palette without shifting intentionally
        // colored arrows (a CSS invert filter would change every color).
        const themedSvg = job.environment === 'tikzpicture' ? svg : svg
            .replace(/(["'])(?:#fff(?:fff)?|white)\1/gi, '$1#1a1d23$1')
            .replace(/(["'])(?:#000(?:000)?|black)\1/gi, '$1#fff$1');
        const image = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(themedSvg)}`;
        results.delete(job.cacheKey);
        results.set(job.cacheKey, image);
        while (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
        job.resolve(image);
    } catch (reason) {
        job.reject(reason instanceof Error ? reason : new Error(String(reason)));
    } finally {
        runNext();
    }
}

function runNext() {
    if (!ready || active || !frame?.contentWindow) return;
    active = queue.shift();
    if (!active) return;
    frame.contentWindow.postMessage({ mathNoteTikz: true, id: active.id, source: active.source,
        macroDefinitions: active.macroDefinitions, libraries: active.libraries }, '*');
    timer = setTimeout(() => {
        // A timed-out engine may still be working. Restart it rather than
        // delivering a late image to the next job.
        frame?.remove();
        frame = undefined;
        ready = false;
        void finish(new Error('Diagram rendering timed out.'));
        ensureFrame();
    }, 20_000);
}

function ensureFrame() {
    if (frame) return;
    window.addEventListener('message', onMessage);
    frame = document.createElement('iframe');
    frame.title = 'Math diagram renderer';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none';
    frame.src = `${import.meta.env.BASE_URL}tikz-renderer.html`;
    document.body.appendChild(frame);
}

function onMessage(event: MessageEvent) {
    if (event.source !== frame?.contentWindow || event.data?.mathNoteTikz !== true) return;
    if (event.data.ready === true) {
        ready = true;
        runNext();
        return;
    }
    if (event.data.id !== active?.id) return;
    if (typeof event.data.error === 'string') void finish(new Error(event.data.error));
    else if (typeof event.data.svg === 'string' && event.data.svg.trimStart().startsWith('<svg')) {
        void finish(undefined, event.data.svg);
    } else void finish(new Error('Diagram renderer returned invalid SVG.'));
}

export function renderTikzDiagram(source: string, macros: Record<string, string> = {}, signal?: AbortSignal): Promise<string> {
    if (source.length > 50_000) return Promise.reject(new Error('Diagram source is too large.'));
    const parsed = parseTikzMath(source);
    if (!parsed) return Promise.reject(new Error('Use one complete tikzpicture or tikzcd environment.'));
    const unsupported = parsed.libraries.filter(name => !(TIKZ_LIBRARIES as readonly string[]).includes(name));
    if (unsupported.length) return Promise.reject(new Error(`Unsupported TikZ library: ${unsupported.join(', ')}. Available libraries: ${TIKZ_LIBRARIES.join(', ')}.`));
    let macroDefinitions: string;
    try {
        macroDefinitions = tikzMacroDefinitions(macros);
    } catch (error) {
        return Promise.reject(error);
    }
    const cacheKey = JSON.stringify([source, macroDefinitions]);
    const cached = results.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    if (signal?.aborted) return Promise.reject(new DOMException('Rendering cancelled.', 'AbortError'));
    ensureFrame();
    return new Promise((resolve, reject) => {
        const job: Pending = { id: ++sequence, source: parsed.body, libraries: parsed.libraries, environment: parsed.environment,
            macroDefinitions, cacheKey, signal, resolve, reject };
        if (signal) {
            job.onAbort = () => {
                const index = queue.indexOf(job);
                if (index >= 0) queue.splice(index, 1);
                reject(new DOMException('Rendering cancelled.', 'AbortError'));
            };
            signal.addEventListener('abort', job.onAbort, { once: true });
        }
        queue.push(job);
        runNext();
    });
}

// Existing integrations can keep their commutative-diagram entry point.
export const renderTikzCd = renderTikzDiagram;
