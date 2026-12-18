import { describe, expect, it } from 'vitest'
import { formatCostUsd, formatErrorMessage, runCatching, runCatchingAsync } from './utils'

describe('formatCostUsd', () => {
  it('formats typical costs with two decimals', () => {
    expect(formatCostUsd(1.234)).toBe('1.23')
    expect(formatCostUsd(0.02)).toBe('0.02')
  })

  it('uses 4 fractional digits when the cost would render as 0.00', () => {
    expect(formatCostUsd(0.0042)).toBe('0.0042')
    expect(formatCostUsd(0.009999)).toBe('0.0100')
  })

  it('normalizes negative values to 0.00', () => {
    expect(formatCostUsd(-0.42)).toBe('0.00')
  })

  it('formats zero as 0.00', () => {
    expect(formatCostUsd(0)).toBe('0.00')
  })
})

describe('runCatching', () => {
  it('wraps a successful call', () => {
    expect(runCatching(() => 42)).toEqual({ ok: true, value: 42 })
  })

  it('wraps a throwing call', () => {
    const error = new Error('boom')
    expect(
      runCatching(() => {
        throw error
      }),
    ).toEqual({ ok: false, error })
  })
})

describe('runCatchingAsync', () => {
  it('wraps a resolved promise', async () => {
    await expect(runCatchingAsync(() => Promise.resolve(42))).resolves.toEqual({ ok: true, value: 42 })
  })

  it('wraps a rejected promise', async () => {
    const error = new Error('boom')
    await expect(runCatchingAsync(() => Promise.reject(error))).resolves.toEqual({ ok: false, error })
  })
})

describe('formatErrorMessage', () => {
  it('formats Error instances', () => {
    expect(formatErrorMessage(new Error('models.json exploded'))).toBe('models.json exploded')
  })

  it('formats non-Error throws', () => {
    expect(formatErrorMessage('this is not an error')).toBe('this is not an error')
  })
})
