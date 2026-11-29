import { expect, test } from 'playwright/test';
import http from 'node:http';
import { once } from 'node:events';

test('same-site foreign pages cannot read or write the local workspace', async ({ page, request, baseURL }) => {
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const before = await (await request.get('/api/blocks')).json();
    // A different port is same-site but a different origin: it is a realistic
    // browser attack surface even when the workspace listens only on loopback.
    const foreign = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html><body>Foreign page</body></html>'); });
    foreign.listen(0, '127.0.0.1');
    await once(foreign, 'listening');
    const otherOrigin = `http://127.0.0.1:${(foreign.address() as import('node:net').AddressInfo).port}`;
    try {
        await page.goto(otherOrigin + '/');
        expect(await page.evaluate(async url => {
            try { await fetch(url + '/api/blocks'); return 'read'; } catch { return 'blocked'; }
        }, baseURL)).toBe('blocked');
        const rejectedForm = Promise.race([
            page.waitForResponse(response => response.url() === baseURL + '/api/blocks').then(response => response.status()),
            page.waitForEvent('requestfailed', req => req.url() === baseURL + '/api/blocks').then(() => 'blocked')
        ]);
        await page.evaluate(url => {
            const target = document.createElement('iframe'); target.name = 'form-target'; document.body.append(target);
            const form = document.createElement('form'); form.method = 'POST'; form.action = url + '/api/blocks'; form.target = target.name;
            const field = document.createElement('input'); field.name = 'title'; field.value = 'Unauthorized note'; form.append(field);
            document.body.append(form); form.submit();
        }, baseURL);
        expect([403, 'blocked']).toContain(await rejectedForm);
        expect(await (await request.get('/api/blocks')).json()).toEqual(before);
        expect((await request.get('/api/blocks', { headers: { Host: 'rebound.evil.test' } })).status()).toBe(403);
        await page.goto(baseURL!);
        await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    } finally {
        foreign.closeAllConnections();
        await new Promise<void>(resolve => foreign.close(() => resolve()));
    }
});
