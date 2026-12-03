const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AUTH_HEADER, createLocalSession, localRequestHeaders } = require('../desktop/local-server-session.cjs');

test('desktop sessions use independent 256-bit credentials', () => {
  const a = createLocalSession(3210), b = createLocalSession(3210);
  assert.match(a.token, /^[a-f0-9]{64}$/);
  assert.notEqual(a.token, b.token);
  assert.equal(a.origin, 'http://127.0.0.1:3210');
});

test('only the trusted main window and origin receive the active credential', () => {
  const active = createLocalSession(3210);
  const details = {
    url: active.origin + '/api/events', webContentsId: 42, resourceType: 'xhr',
    frame: { parent: null, url: active.origin + '/' }, requestHeaders: { Accept: 'text/event-stream' }
  };
  assert.equal(localRequestHeaders(details, active, 42)[AUTH_HEADER], active.token);
  assert.equal(localRequestHeaders({ ...details, resourceType: 'mainFrame', frame: null }, active, 42)[AUTH_HEADER], active.token);
  for (const change of [
    { url: 'https://example.com/image.png' }, { url: 'http://127.0.0.1:3211/api/blocks' },
    { url: 'http://127.0.0.1:3210.evil.test/api/blocks' }, { url: 'http://localhost:3210/api/blocks' },
    { webContentsId: 43 }, { webContentsId: undefined }, { frame: null },
    { frame: { parent: null, url: 'https://evil.test/' } },
    { frame: { parent: {}, url: active.origin + '/' } }, { frame: { parent: null, url: 'about:blank' } }
  ]) {
    assert.equal(localRequestHeaders({ ...details, ...change }, active, 42)[AUTH_HEADER], undefined, JSON.stringify(change));
  }
  assert.equal(localRequestHeaders(details, null, 42)[AUTH_HEADER], undefined);
  assert.equal(localRequestHeaders({ ...details, webContentsId: undefined }, active, undefined)[AUTH_HEADER], undefined);
});

test('only generated startup assets can use the new request origin before the frame commits', () => {
  const active = createLocalSession(3211);
  const bundle = {
    url: active.origin + '/assets/index-Bo8rBT-N.js', method: 'GET', resourceType: 'script',
    webContentsId: 42, initiatorOrigin: active.origin, requestHeaders: {},
    frame: { parent: null, url: 'http://127.0.0.1:3210/' }
  };
  for (const frame of [bundle.frame, null, { parent: null, url: '' }]) {
    assert.equal(localRequestHeaders({ ...bundle, frame }, active, 42)[AUTH_HEADER], active.token);
    const stylesheet = { ...bundle, frame, url: active.origin + '/assets/index-EasyW8r1.css', resourceType: 'stylesheet' };
    assert.equal(localRequestHeaders(stylesheet, active, 42)[AUTH_HEADER], active.token);
  }
  for (const change of [
    { initiatorOrigin: 'http://127.0.0.1:3210' }, { initiatorOrigin: 'null' }, { initiatorOrigin: undefined },
    { webContentsId: 43 }, { method: 'POST' }, { resourceType: 'xhr' }, { resourceType: 'subFrame' },
    { url: active.origin + '/api/blocks' }, { url: active.origin + '/api/assets/notes.js' },
    { url: active.origin + '/vendor/tikzjax.js' }, { url: 'https://example.com/assets/index-Bo8rBT-N.js' },
    { frame: { parent: { url: active.origin }, url: active.origin + '/tikz-renderer.html' } }
  ]) {
    assert.equal(localRequestHeaders({ ...bundle, ...change }, active, 42)[AUTH_HEADER], undefined, JSON.stringify(change));
  }
});

test('the diagram child frame can load only its renderer resources, never workspace APIs', () => {
  const active = createLocalSession(3210);
  const parent = { parent: null, url: active.origin + '/' };
  const frame = { parent, url: active.origin + '/tikz-renderer.html' };
  const details = { url: active.origin + '/tikz-renderer.html', webContentsId: 42,
    frame: { parent, url: '' }, resourceType: 'subFrame', requestHeaders: {} };
  assert.equal(localRequestHeaders(details, active, 42)[AUTH_HEADER], active.token);
  for (const resource of ['/vendor/tikzjax.js', '/tikz-renderer-controller.js', '/vendor/bakoma/fonts/cmr10.ttf']) {
    assert.equal(localRequestHeaders({ ...details, url: active.origin + resource, resourceType: 'script', frame }, active, 42)[AUTH_HEADER], active.token);
  }
  for (const resource of ['/api/blocks', '/api/events', '/', '/assets/app.js']) {
    assert.equal(localRequestHeaders({ ...details, url: active.origin + resource, resourceType: 'xhr', frame }, active, 42)[AUTH_HEADER], undefined);
  }
});

test('a credential is stripped on external redirects and forged renderer headers are replaced', () => {
  const active = createLocalSession(3210);
  const details = {
    url: 'https://example.com/', resourceType: 'mainFrame', webContentsId: 42,
    requestHeaders: { 'X-Math-Note-Session': 'old-secret', [AUTH_HEADER]: 'forged', Accept: 'text/html' }
  };
  assert.deepEqual(localRequestHeaders(details, active, 42), { Accept: 'text/html' });
  assert.equal(details.requestHeaders[AUTH_HEADER], 'forged', 'Do not mutate Electron request objects');
  assert.deepEqual(localRequestHeaders({ ...details, url: active.origin }, active, 42), { Accept: 'text/html', [AUTH_HEADER]: active.token });
  const next = createLocalSession(3211);
  assert.deepEqual(localRequestHeaders({ ...details, url: active.origin }, next, 42), { Accept: 'text/html' });
});
