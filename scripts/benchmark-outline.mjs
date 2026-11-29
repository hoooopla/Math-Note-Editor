import { performance } from 'node:perf_hooks';
import { buildContentOutline, clearContentOutlineCache } from '../src/lib/content-outline.ts';
import { performanceFixture } from '../tests/helpers/performance-fixture.mjs';

const blocks = performanceFixture(1).map((block, index) => ({ ...block, id: `fixture-${index}` }));
const blocksById = Object.fromEntries(blocks.map(block => [block.id, block]));
const idsByLabel = Object.fromEntries(blocks.map(block => [block.label, block.id]));
const root = blocks.find(block => block.label === 'test:performance/unique-note');
if (!root) throw new Error('Missing performance fixture root');
const runs = 30;
let checksum = 0;
const measure = (clearEachTime) => {
  const started = performance.now();
  for (let index = 0; index < runs; index++) {
    if (clearEachTime) clearContentOutlineCache();
    checksum += buildContentOutline(root.id, blocksById, idsByLabel).length;
  }
  return Math.round((performance.now() - started) * 10) / 10;
};
measure(false); // JIT warm-up
const samples = Array.from({ length: 5 }, () => ({ cold: measure(true), warm: measure(false) }));
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log(JSON.stringify({ runs, checksum, coldMs: median(samples.map(sample => sample.cold)), warmMs: median(samples.map(sample => sample.warm)), samples }, null, 2));
