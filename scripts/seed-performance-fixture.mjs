import { performanceFixture } from '../tests/helpers/performance-fixture.mjs';

const base = process.env.PERFORMANCE_TEST_URL || 'http://127.0.0.1:3100';
const scale = process.env.STRESS_SCALE || '1';
const runtimeResponse = await fetch(`${base}/api/runtime`);
if (!runtimeResponse.ok || !(await runtimeResponse.json()).testMode) {
  throw new Error('Refusing to seed notes: the target is not an in-memory test server.');
}
const existingResponse = await fetch(`${base}/api/blocks?metaOnly=true`);
if (!existingResponse.ok) throw new Error('Could not read the test workspace.');
const existing = new Set((await existingResponse.json()).map(block => block.label));
for (const block of performanceFixture(scale)) {
  if (existing.has(block.label)) continue;
  const response = await fetch(`${base}/api/blocks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(block)
  });
  if (!response.ok) throw new Error(`Could not create ${block.title}: ${await response.text()}`);
  console.log(`Created ${block.title} (${block.label})`);
}
console.log(`Performance fixtures are available at ${base}`);
