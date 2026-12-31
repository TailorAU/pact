import { performance } from 'node:perf_hooks';

export interface WaitUntilExpiryOptions {
  readonly shouldContinue: () => boolean;
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxWallWaitMs?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Awaits until wall-clock `now() >= targetExpiryMs`, looping over Node.js/libuv
 * early timer wakeups (~1 ms jitter) while exiting immediately if `shouldContinue()`
 * becomes false (e.g. concurrent objection/attestation) or if a monotonic safety
 * ceiling elapses (guarding against backwards wall-clock jumps).
 */
export async function waitUntilWallClockExpiry(
  targetExpiryMs: number,
  options: WaitUntilExpiryOptions,
): Promise<void> {
  const now = options.now ?? Date.now;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const sleepFn = options.sleep ?? defaultSleep;
  const initialRemaining = Math.max(0, targetExpiryMs - now());
  const maxWaitMs = options.maxWallWaitMs ?? initialRemaining + 2000;
  const monotonicDeadline = monotonicNow() + maxWaitMs;

  while (options.shouldContinue()) {
    const remainingMs = targetExpiryMs - now();
    if (remainingMs <= 0) break;
    const monotonicBudget = monotonicDeadline - monotonicNow();
    if (monotonicBudget <= 0) break;
    await sleepFn(Math.min(remainingMs, monotonicBudget));
  }
}
