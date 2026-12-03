const { randomBytes } = require('node:crypto');

const AUTH_HEADER = 'x-math-note-session';

function createLocalSession(port) {
  return { origin: `http://127.0.0.1:${port}`, token: randomBytes(32).toString('hex') };
}

// This runs only in Electron's main process. Never expose the token through
// preload, renderer state, URLs, or an unrestricted session-wide header.
function localRequestHeaders(details, active, mainContentsId) {
  const headers = { ...details.requestHeaders };
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === AUTH_HEADER) delete headers[name];
  }
  if (!active || mainContentsId === undefined || details.webContentsId !== mainContentsId) return headers;
  try {
    const target = new URL(details.url);
    if (target.origin !== active.origin) return headers;
    if (details.resourceType !== 'mainFrame') {
      const frame = details.frame;
      const trustedRoot = candidate => {
        try { return candidate && !candidate.parent && new URL(candidate.url).origin === active.origin; }
        catch { return false; }
      };
      const rendererPath = '/tikz-renderer.html';
      const openingRenderer = details.resourceType === 'subFrame' && target.pathname === rendererPath
        && (trustedRoot(frame) || trustedRoot(frame?.parent));
      // The new document can request bundled files before Electron updates the
      // frame URL after switching workspaces. Use the request's Chromium origin
      // for these generated files only. Workspace APIs still require the frame.
      const loadingBundle = !frame?.parent && details.initiatorOrigin === active.origin && details.method === 'GET'
        && ((details.resourceType === 'script' && /^\/assets\/[\w-]+\.js$/.test(target.pathname))
          || (details.resourceType === 'stylesheet' && /^\/assets\/[\w-]+\.css$/.test(target.pathname)));
      if (!trustedRoot(frame) && !openingRenderer && !loadingBundle) {
        const rendererResource = frame?.parent && trustedRoot(frame.parent)
          && new URL(frame.url).origin === active.origin && new URL(frame.url).pathname === rendererPath
          && (target.pathname === '/tikz-renderer-controller.js' || target.pathname.startsWith('/vendor/'));
        if (!rendererResource) return headers;
      }
    }
    headers[AUTH_HEADER] = active.token;
  } catch { /* Untrusted, opaque, or detached frames receive no credential. */ }
  return headers;
}

module.exports = { AUTH_HEADER, createLocalSession, localRequestHeaders };
