import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

export const DESKTOP_AUTH_HEADER = 'x-math-note-session';

export function localListenHost(requested = '127.0.0.1') {
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(requested)) {
        throw new Error('The notes server supports local connections only. Use 127.0.0.1, localhost, or ::1; network access requires an authenticated remote mode.');
    }
    return requested === '[::1]' ? '::1' : requested;
}

export function localRequestBoundary(port: number, desktopToken?: string): RequestHandler {
    const aliases = ['127.0.0.1', 'localhost', '[::1]'];
    const hosts = new Set(aliases.flatMap(host => port === 80 ? [host, `${host}:80`] : [`${host}:${port}`]));
    const expectedBytes = desktopToken ? Buffer.from(desktopToken) : null;
    return (req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // Only the isolated diagram engine is intentionally framed by the app.
        const diagramFrame = req.path === '/tikz-renderer.html';
        res.setHeader('X-Frame-Options', diagramFrame ? 'SAMEORIGIN' : 'DENY');
        res.setHeader('Content-Security-Policy', diagramFrame ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
        const reject = (status: number, error: string) => { res.status(status).setHeader('Cache-Control', 'no-store'); res.json({ error }); };
        const host = req.headers.host?.toLowerCase();
        if (!host || !hosts.has(host) || req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'host').length !== 1) {
            reject(403, 'Unrecognized local server address.'); return;
        }
        const origin = new URL(`http://${host}`).origin;
        // A link from another site may open the public browser app shell.
        // Cross-site API, image, subframe, and desktop requests remain denied.
        const publicNavigation = !desktopToken && (req.method === 'GET' || req.method === 'HEAD')
            && /^\/(?:index\.html)?(?:\?|$)/.test(req.url)
            && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
        if (req.headers.origin !== undefined && req.headers.origin !== origin) {
            reject(403, 'Requests must originate from this notes app.'); return;
        }
        if (req.headers.origin === undefined && req.headers.referer !== undefined && !publicNavigation) {
            try { if (new URL(req.headers.referer).origin !== origin) throw new Error(); }
            catch { reject(403, 'Requests must originate from this notes app.'); return; }
        }
        const site = req.headers['sec-fetch-site'];
        if (site !== undefined && site !== 'same-origin' && site !== 'none' && !publicNavigation) {
            reject(403, 'Cross-origin requests to the notes server are blocked.'); return;
        }
        if (expectedBytes) {
            res.setHeader('Cache-Control', 'no-store');
            const supplied = req.headers[DESKTOP_AUTH_HEADER];
            const suppliedBytes = Buffer.from(typeof supplied === 'string' ? supplied : '');
            if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) {
                reject(401, 'Open this workspace through the desktop app.'); return;
            }
        } else if (/^\/api(?:\/|\?|$)/i.test(req.url)) res.setHeader('Cache-Control', 'no-store');
        // Browser forms cannot submit JSON without an origin-checked preflight.
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            const type = req.headers['content-type'];
            if ((type !== undefined || Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])
                && !(typeof type === 'string' && /^application\/json(?:\s*;|$)/i.test(type))) {
                reject(415, 'Note changes require JSON requests.'); return;
            }
        }
        next();
    };
}
