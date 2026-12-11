import { setTimeout } from 'node:timers/promises';

export async function waitFor(label, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  do {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) break;
    await setTimeout(50);
  } while (Date.now() < deadline);
  throw new Error(`${label} did not become ready within ${timeoutMs}ms`, {
    cause: lastError,
  });
}
