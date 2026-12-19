/**
 * Resolves a demonstration payload asynchronously while honoring AbortSignal
 * cancellation so React Query cancellation works identically in Demo Mode and API Mode.
 */
export async function resolveDemoAsync<T>(
  produce: () => T,
  signal?: AbortSignal,
  delayMs = 120
): Promise<T> {
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  if (delayMs <= 0) {
    return produce();
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);

    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });

  return produce();
}
