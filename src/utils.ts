export type Try<T> = { ok: true; value: T } | { ok: false; error: unknown }

export function runCatching<T>(fn: () => T): Try<T> {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error }
  }
}

export async function runCatchingAsync<T>(fn: () => Promise<T>): Promise<Try<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (error) {
    return { ok: false, error }
  }
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

/** Formats a USD cost: negative values are clamped to zero, sub-cent values keep 4 digits. */
export function formatCostUsd(cost: number): string {
  // negative deltas (month rollover, refunds, concurrent-key noise) are meaningless: clamp to zero
  const normalized = cost < 0 ? 0 : cost
  // deltas below one cent would render as $0.00: keep sub-cent precision visible
  const fractionDigits = normalized > 0 && normalized < 0.01 ? 4 : 2
  return normalized.toFixed(fractionDigits)
}
