import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { DESKTOP_AUTH_HEADER, localListenHost, localRequestBoundary } from '../src/lib/server-request-boundary';

test('server binding accepts loopback addresses only', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]']) assert.ok(localListenHost(host));
    assert.equal(localListenHost(), '127.0.0.1');
    assert.equal(localListenHost('[::1]'), '::1');
    for (const host of ['0.0.0.0', '::', '192.168.1.5', 'example.com', 'localhost.evil', '']) {
        assert.throws(() => localListenHost(host), /local connections only/);
    }
});

async function fixture(token?: string) {
    const app = express();
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as import('node:net').AddressInfo).port;
    let writes = 0;
    app.use(localRequestBoundary(port, token));
    app.use(express.json());
    app.get('*', (_req, res) => res.json({ ok: true }));
    app.post('/api/blocks', (_req, res) => { writes++; res.json({ ok: true }); });
    const origin = `http://127.0.0.1:${port}`;
    const request = (url: string, headers: http.OutgoingHttpHeaders = {}, method = 'GET', body = '') =>
        new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
            const req = http.request(origin + url, { headers, method }, res => {
                res.resume();
                res.once('end', () => resolve({ status: res.statusCode!, headers: res.headers }));
            });
            req.once('error', reject); req.end(body);
        });
    return { origin, port, request, writes: () => writes, close: () => new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();
    }) };
}

test('browser server accepts ordinary same-origin API, images, events, JSON saves and local scripts', async () => {
    const f = await fixture();
    try {
        for (const route of ['/', '/api/runtime', '/api/assets/proof.png', '/api/events', '/assets/app.js']) {
            const response = await f.request(route, { Origin: f.origin, 'Sec-Fetch-Site': 'same-origin' });
            assert.equal(response.status, 200, route);
            assert.equal(response.headers['x-frame-options'], 'DENY');
            assert.equal(response.headers['x-content-type-options'], 'nosniff');
        }
        assert.equal((await f.request('/api/blocks', { 'Content-Type': 'application/json; charset=UTF-8' }, 'POST', '{}')).status, 200);
        assert.equal((await f.request('/api/blocks', { Origin: f.origin, 'Content-Type': 'application/json' }, 'POST', '{}')).status, 200);
        assert.equal(f.writes(), 2);
        const diagram = await f.request('/tikz-renderer.html');
        assert.equal(diagram.headers['x-frame-options'], 'SAMEORIGIN');
        assert.equal(diagram.headers['content-security-policy'], "frame-ancestors 'self'");
        for (const alias of ['localhost', '[::1]']) {
            assert.equal((await f.request('/api/runtime', { Host: `${alias}:${f.port}`, Origin: `http://${alias}:${f.port}` })).status, 200);
        }
    } finally { await f.close(); }
});

test('untrusted hosts, origins, referrers, forms and fetch metadata are rejected before parsing or writes', async () => {
    const f = await fixture();
    try {
        const bad = [
            { Host: `evil.test:${f.port}` }, { Host: '127.0.0.1:1' }, { Host: `localhost.evil:${f.port}` },
            { Origin: 'https://evil.test' }, { Origin: 'null' }, { Origin: `${f.origin}.evil` },
            { Origin: `http://localhost:${f.port}` }, { Referer: 'https://evil.test/' }, { Referer: 'garbage' },
            { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }
        ];
        for (const headers of bad) {
            // Invalid JSON must never reach the body parser (400) or handler.
            assert.equal((await f.request('/api/blocks', { 'Content-Type': 'application/json', ...headers }, 'POST', '{broken')).status, 403);
            assert.equal((await f.request('/api/blocks', headers)).status, 403);
        }
        const duplicate = net.createConnection({ host: '127.0.0.1', port: f.port });
        try {
            await once(duplicate, 'connect');
            duplicate.write(`GET /api/blocks HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nHost: 127.0.0.1:${f.port}\r\nConnection: close\r\n\r\n`);
            const chunks = [];
            for await (const chunk of duplicate) chunks.push(chunk);
            assert.match(Buffer.concat(chunks).toString(), /^HTTP\/1\.1 (?:400|403)/);
        } finally { duplicate.destroy(); }
        for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
            assert.equal((await f.request('/api/blocks', { 'Content-Type': type }, 'POST', 'body')).status, 415);
        }
        assert.equal(f.writes(), 0);
    } finally { await f.close(); }
});

test('only public top-level browser app navigation may come from another site', async () => {
    const f = await fixture();
    try {
        const headers = { Referer: 'https://foreign.example/page', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
        assert.equal((await f.request('/?preview=test', headers)).status, 200);
        assert.equal((await f.request('/index.html', headers)).status, 200);
        for (const route of ['/api/runtime', '/api/events', '/api/assets/proof.png', '/%61pi/runtime', '/other']) {
            assert.equal((await f.request(route, headers)).status, 403);
        }
        assert.equal((await f.request('/', { ...headers, 'Sec-Fetch-Dest': 'iframe' })).status, 403);
    } finally { await f.close(); }
});

test('desktop requires its exact credential on every route, including shell and static files', async () => {
    const token = 'a'.repeat(64);
    const f = await fixture(token);
    try {
        for (const route of ['/', '/api/runtime', '/api/events', '/api/assets/proof.png', '/assets/app.js', '/registerSW.js']) {
            assert.equal((await f.request(route)).status, 401);
            assert.equal((await f.request(route, { [DESKTOP_AUTH_HEADER]: 'b'.repeat(64) })).status, 401);
            const response = await f.request(route, { [DESKTOP_AUTH_HEADER]: token });
            assert.equal(response.status, 200);
            assert.equal(response.headers['cache-control'], 'no-store');
        }
        assert.equal((await f.request('/api/blocks', { [DESKTOP_AUTH_HEADER]: token, Origin: 'https://evil.test', 'Content-Type': 'application/json' }, 'POST', '{}')).status, 403);
        assert.equal((await f.request('/api/blocks', { 'Content-Type': 'application/json' }, 'POST', '{}')).status, 401);
        assert.equal(f.writes(), 0);
    } finally { await f.close(); }
});
