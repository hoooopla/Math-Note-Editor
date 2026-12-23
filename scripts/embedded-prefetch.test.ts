import assert from 'node:assert/strict';
import test from 'node:test';
import {
    configureEmbeddedPrefetch, prepareExpandedTab,
    EMBEDDED_PREFETCH_MAX_CONCURRENCY,
    getEmbeddedPrefetchStateForTests,
    resetEmbeddedPrefetchWorkspace,
    scheduleEmbeddedBlockPrefetch,
    scheduleEmbeddedDescendantPrefetch
} from '../src/lib/embedded-prefetch';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture() {
    const state = {
        blocksById: {} as Record<string, { content?: string; label?: string }>,
        blockIdByLabel: {} as Record<string, string>,
        blockLoadErrors: {} as Record<string, string>,
        activeTab: 'root', openTabs: ['root'],
        loadBlockContent: async (_id: string) => {}
    };
    resetEmbeddedPrefetchWorkspace();
    configureEmbeddedPrefetch(() => state);
    return state;
}

test('deduplicates note loads, bounds concurrency, and promotes viewport work', async () => {
    fixture();
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const tasks: Promise<void>[] = [];
    for (let index = 0; index < EMBEDDED_PREFETCH_MAX_CONCURRENCY; index++) {
        tasks.push(scheduleEmbeddedBlockPrefetch(`busy-${index}`, () => new Promise(resolve => {
            started.push(`busy-${index}`);
            releases.push(resolve);
        })));
    }
    const background = scheduleEmbeddedBlockPrefetch('background', async () => { started.push('background'); }, 'descendant');
    const promoted = scheduleEmbeddedBlockPrefetch('promoted', async () => { started.push('promoted'); }, 'descendant');
    const same = scheduleEmbeddedBlockPrefetch('promoted', async () => { assert.fail('duplicate loader ran'); });
    assert.equal(same, promoted);
    assert.equal(started.length, EMBEDDED_PREFETCH_MAX_CONCURRENCY);
    assert.deepEqual(getEmbeddedPrefetchStateForTests(), { queued: 2, inFlight: EMBEDDED_PREFETCH_MAX_CONCURRENCY });
    releases.shift()!();
    await tick();
    assert.equal(started[EMBEDDED_PREFETCH_MAX_CONCURRENCY], 'promoted');
    releases.forEach(release => release());
    await Promise.all([...tasks, background, promoted]);
    await tick();
    assert.deepEqual(getEmbeddedPrefetchStateForTests(), { queued: 0, inFlight: 0 });
});

test('workspace reset prevents queued work from loading a previous workspace', async () => {
    fixture();
    const releases: Array<() => void> = [];
    const tasks = Array.from({ length: EMBEDDED_PREFETCH_MAX_CONCURRENCY }, (_, index) =>
        scheduleEmbeddedBlockPrefetch(`busy-${index}`, () => new Promise<void>(resolve => releases.push(resolve))));
    let obsoleteLoads = 0;
    const obsolete = scheduleEmbeddedBlockPrefetch('old-note', async () => { obsoleteLoads++; });
    resetEmbeddedPrefetchWorkspace();
    releases.forEach(release => release());
    await Promise.all([...tasks, obsolete]);
    await tick();
    assert.equal(obsoleteLoads, 0);
});

test('does not automatically retry a note with an explicit load error', async () => {
    const state = fixture();
    state.blockLoadErrors.failed = 'Read failed';
    let loads = 0;
    await scheduleEmbeddedBlockPrefetch('failed', async () => { loads++; });
    assert.equal(loads, 0);
});

test('small recursive graphs load once and respect the depth limit', async () => {
    const state = fixture();
    const bodies: Record<string, string> = {
        one: '[[two∨]] [[two∨]]', two: '[[three∨]]', three: '[[four∨]]', four: 'Should stay deferred'
    };
    state.blockIdByLabel = { one: 'one', two: 'two', three: 'three', four: 'four' };
    const loads: string[] = [];
    state.loadBlockContent = async id => {
        loads.push(id);
        state.blocksById[id] = { content: bodies[id] };
    };
    scheduleEmbeddedDescendantPrefetch('[[one∨]] [[one∨]]', 'root', ['root']);
    for (let turn = 0; turn < 8; turn++) await tick();
    assert.deepEqual(loads, ['one', 'two', 'three']);
});

test('active tab continues past eager limits, resolves relative links and stops at cycles and closed links', async () => {
    const state = fixture();
    const bodies: Record<string, string> = { root: '[[/a∨]] [[/b]] [[root/a∨]] [[missing∨]]' };
    for (let i = 0; i < 52; i++) bodies['root/a' + (i || '')] = i === 51 ? '[[root∨]]' : '[[root/a' + (i + 1) + '∨]]';
    for (const label of [...Object.keys(bodies), 'root/b']) {
        state.blockIdByLabel[label] = label;
        state.blocksById[label] = { label };
    }
    const loaded: string[] = [];
    state.loadBlockContent = async id => {
        loaded.push(id);
        state.blocksById[id].content = bodies[id];
    };
    await prepareExpandedTab('root', new AbortController().signal, tick);
    assert.deepEqual(loaded, Object.keys(bodies));
});

test('switching tabs during a slow read stops descendant work', async () => {
    const state = fixture();
    state.blocksById.root = { label: 'root', content: '[[slow∨]]' };
    state.blockIdByLabel = { slow: 'slow', obsolete: 'obsolete' };
    const loaded: string[] = [];
    state.loadBlockContent = async id => {
        loaded.push(id);
        state.activeTab = 'other';
        state.blocksById[id] = { label: id, content: '[[obsolete∨]]' };
    };
    await prepareExpandedTab('root', new AbortController().signal, tick);
    assert.deepEqual(loaded, ['slow']);
});
