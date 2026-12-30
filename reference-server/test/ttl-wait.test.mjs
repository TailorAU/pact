import test from 'node:test';
import assert from 'node:assert/strict';
import { waitUntilWallClockExpiry } from '../dist/ttl-wait.js';

test('loops past Node.js/libuv early timer wakeup (~1 ms jitter) until wall-clock expiry', async () => {
  let wallMs = 10_000;
  let monoMs = 0;
  const sleeps = [];

  await waitUntilWallClockExpiry(11_000, {
    shouldContinue: () => true,
    now: () => wallMs,
    monotonicNow: () => monoMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      // Simulate libuv waking 1 ms early on the first sleep.
      const advance = sleeps.length === 1 ? Math.max(0, ms - 1) : ms;
      wallMs += advance;
      monoMs += advance;
    },
  });

  assert.deepEqual(sleeps, [1000, 1]);
  assert.ok(wallMs >= 11_000);
});

test('exits immediately when shouldContinue turns false mid-wait', async () => {
  let wallMs = 10_000;
  let monoMs = 0;
  let active = true;
  const sleeps = [];

  await waitUntilWallClockExpiry(11_000, {
    shouldContinue: () => active,
    now: () => wallMs,
    monotonicNow: () => monoMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      wallMs += 200;
      monoMs += 200;
      active = false;
    },
  });

  assert.deepEqual(sleeps, [1000]);
  assert.equal(wallMs, 10_200);
});

test('stops at monotonic safety ceiling if wall clock jumps backwards', async () => {
  let wallMs = 10_000;
  let monoMs = 0;
  const sleeps = [];

  await waitUntilWallClockExpiry(11_000, {
    shouldContinue: () => true,
    now: () => wallMs,
    monotonicNow: () => monoMs,
    maxWallWaitMs: 1500,
    sleep: async (ms) => {
      sleeps.push(ms);
      // Wall clock stays stuck / jumps back while monotonic clock advances.
      wallMs -= 500;
      monoMs += ms;
    },
  });

  assert.deepEqual(sleeps, [1000, 500]);
  assert.equal(monoMs, 1500);
});
