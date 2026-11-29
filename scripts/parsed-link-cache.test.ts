import assert from 'node:assert/strict';
import test from 'node:test';
import { clearParsedLinkCache, parseEmbeddedLinks } from '../src/lib/embedded-link-syntax';
import { parseEmbeddedLinks as parseCore } from '../src/lib/note-display-core.mjs';

test('cached links preserve syntax, offsets, and independent mutable results', () => {
    clearParsedLinkCache();
    const source = String.raw`$[[hidden]]$ [[@/child∨]] [[a\|\|b || Alias $x$]]
[[repeated]] [[repeated]] \[[escaped]]
odd $ dollar [[visible]]`;
    const expected = parseCore(source);
    const first = parseEmbeddedLinks(source);
    assert.deepEqual(first, expected);
    first[0].label = 'caller mutation';
    first.push({ ...first[0] });
    assert.deepEqual(parseEmbeddedLinks(source), expected);
    const next = source.replace('child', 'renamed');
    assert.deepEqual(parseEmbeddedLinks(next), parseCore(next));
    assert.deepEqual(parseEmbeddedLinks(source), expected);
    clearParsedLinkCache();
    assert.deepEqual(parseEmbeddedLinks(source), expected);
});

test('cache eviction and oversized sources preserve parsing results', () => {
    clearParsedLinkCache();
    for (let i = 0; i < 30; i++) {
        const source = `${'prose $x$\n'.repeat(1000)}[[/child-${i}∨]]`;
        assert.deepEqual(parseEmbeddedLinks(source), parseCore(source));
    }
    const oversized = `${'x'.repeat(500_001)}[[large || alias]]`;
    assert.deepEqual(parseEmbeddedLinks(oversized), parseCore(oversized));
    assert.deepEqual(parseEmbeddedLinks('[[/child-0∨]]'), parseCore('[[/child-0∨]]'));
    assert.deepEqual(parseEmbeddedLinks('math $x^2$\n\\[y\\]'), []);
});
