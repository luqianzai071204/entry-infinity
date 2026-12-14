import assert from 'node:assert/strict';
// deploy/ is not shipped inside a release tree; keep the test useful in a
// source tree and honest (skip) in a release instead of failing every run.
let createGate;
try {
  ({ createGate } = await import('../deploy/dsh-concurrency-limit.mjs'));
} catch (error) {
  if (error?.code === 'ERR_MODULE_NOT_FOUND') {
    console.log('concurrency test skipped: deploy/ is not part of this tree');
    process.exit(0);
  }
  throw error;
}
const gate = createGate(1);
const first = await gate.acquire(); let secondStarted = false;
const second = gate.acquire().then(release => { secondStarted = true; return release; });
assert.equal(gate.stats().active, 1); assert.equal(gate.stats().queued, 1);
await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(secondStarted, false);
first(); const release = await second; assert.equal(secondStarted, true); release();
const held = await gate.acquire(); const abort = new AbortController(); const pending = gate.acquire(abort.signal); abort.abort(); await assert.rejects(pending); held();
assert.deepEqual(gate.stats(), { active: 0, queued: 0, limit: 1 }); gate.close(); await assert.rejects(gate.acquire());
console.log('model concurrency queue tests passed');
