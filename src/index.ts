import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { type Env, getEnv } from './env'
import { type GetApiKey, getRequestyConfig } from './models-json'
import { type ApiKeyInfo, fetchApiUsage } from './requesty-api'
import { RequestyStatusLoader } from './ui/requesty-status-loader'
import {
  type DiscoveryUi,
  type RefreshModelsRegistry,
  evaluateDiscovery,
  finalizeDiscovery,
  formatDiscoveryFailure,
  getArgumentCompletions,
} from './discovery'
import { type DiscoverySettings, readDiscoverySettings } from './settings'
import { formatCostUsd, runCatching, runCatchingAsync } from './utils'

const COMMAND_NAME = 'requesty-discover'
export const USAGE_STATUS_KEY = 'requesty-usage'

// token suppresses stale writes when turns overlap
let latestToken: object = {}

// monthly_spend snapshot when this session started; the session cost is the delta against it
let sessionBaseline: number | undefined

// noinspection JSUnusedGlobalSymbols
export default function (pi: ExtensionAPI) {
  const env = runCatching(() => getEnv())
  if (!env.ok) {
    console.error('env loading failed', env.error)
    return
  }
  const settings = runCatching(() => readDiscoverySettings(env.value))
  if (!settings.ok) {
    console.error('settings loading failed', settings.error)
    return
  }

  pi.registerCommand(COMMAND_NAME, {
    description: 'Dynamically discover Requesty models, run health checks, and update the local models.json.',
    getArgumentCompletions,
    handler: async (args, ctx) => {
      await runDiscoveryWorkflow(ctx, settings.value, env.value, args)
    },
  })

  pi.on('turn_end', (_event, ctx) => {
    void updateUsageStatus(ctx, settings.value, env.value)
  })

  pi.on('session_start', (event: { reason: string }, ctx) => {
    if (event.reason !== 'startup' && event.reason !== 'reload') sessionBaseline = undefined
    void updateUsageStatus(ctx, settings.value, env.value)
  })

  pi.on('model_select', (_event, ctx) => {
    void updateUsageStatus(ctx, settings.value, env.value)
  })
}

export async function runDiscoveryWorkflow(
  ctx: ExtensionCommandContext,
  settings: DiscoverySettings,
  env: Env,
  args: string,
): Promise<void> {
  const ui = ctx.mode === 'tui' ? createTuiUi(ctx) : ctx.hasUI ? createRpcUi(ctx) : createConsoleUi()
  const evaluationResult = await runWithStatusUi(ctx, ui, 'Discovering models...', statusUi =>
    runCatchingAsync(() => evaluateDiscovery(args, settings, env, statusUi, createGetApiKey(ctx))),
  )
  if (!evaluationResult.ok) {
    ui.notify(formatDiscoveryFailure(evaluationResult.error), 'error')
    return
  }

  const refresh = ctx.hasUI ? createRefreshRegistry(ctx) : undefined
  await finalizeDiscovery(evaluationResult.value, settings, env, ui, refresh)
  await updateUsageStatus(ctx, settings, env)
}

async function runWithStatusUi<T>(
  ctx: ExtensionCommandContext,
  fallbackUi: DiscoveryUi,
  initialMessage: string,
  fn: (statusUi: DiscoveryUi) => Promise<T>,
): Promise<T> {
  if (ctx.mode !== 'tui') return fn(fallbackUi)
  return ctx.ui.custom<T>((tui, theme, _kb, done) => {
    const loader = new RequestyStatusLoader(tui, theme, initialMessage)
    void Promise.resolve()
      .then(() => fn(createTuiUi(ctx, loader)))
      .then(done)
      .catch(done)
    return loader
  })
}

async function updateUsageStatus(ctx: ExtensionContext, settings: DiscoverySettings, env: Env): Promise<void> {
  if (!ctx.hasUI) return // no footer to write to (print/json mode): skip the wasted fetch
  const token: object = {}
  latestToken = token
  const shouldClear = ctx.model?.provider !== settings.providerId
  try {
    if (shouldClear) {
      ctx.ui.setStatus(USAGE_STATUS_KEY, undefined)
      return
    }
    const info = await fetchUsageStatus(createGetApiKey(ctx), settings, env)
    if (latestToken !== token) return
    ctx.ui.setStatus(USAGE_STATUS_KEY, formatUsageStatus(info, sessionCost(info)))
  } catch {
    // best-effort footer update: swallow fetch errors and stale-ctx throws (e.g. after /reload)
  }
}

function sessionCost(info: ApiKeyInfo): number {
  if (sessionBaseline === undefined) {
    sessionBaseline = info.monthlySpend
    return 0
  }
  return info.monthlySpend - sessionBaseline
}

export function formatUsageStatus(info: ApiKeyInfo, sessionCost: number): string {
  const spend = `$${formatCostUsd(info.monthlySpend)}`
  const session = ` | Session: $${formatCostUsd(sessionCost)}`
  if (info.monthlyLimit <= 0) {
    return `${info.name}: ${spend} (unlimited)${session}`
  }
  const limit = `$${formatCostUsd(info.monthlyLimit)}`
  const percent = Math.floor((info.monthlySpend / info.monthlyLimit) * 100)
  return `${info.name}: ${spend}/${limit} (${percent}%)${session}`
}

let lastFetched: { value: ApiKeyInfo; time: Date } | undefined

async function fetchUsageStatus(getApiKey: GetApiKey, settings: DiscoverySettings, env: Env): Promise<ApiKeyInfo> {
  const now = new Date()
  if (lastFetched?.time && now.getTime() - lastFetched.time.getTime() < 2000) {
    return lastFetched.value
  }
  const { provider } = await getRequestyConfig(getApiKey, settings, env)
  const value = await fetchApiUsage(provider)
  lastFetched = { value, time: new Date() }
  return value
}

/**
 * For testing purposes, reset the caches after each run
 */
export function resetUsageStatusCache(): void {
  resetUsageStatusDedup()
  resetSessionBaseline()
}

/** Test-only: busts the 2s fetch dedup without touching the session baseline. */
export function resetUsageStatusDedup(): void {
  lastFetched = undefined
}

/** Test-only: clears the session cost baseline so the next fetch starts a fresh session. */
export function resetSessionBaseline(): void {
  sessionBaseline = undefined
}

/** TUI adapter: routes the workflow's UI needs to Pi's ctx.ui. */
export function createTuiUi(ctx: ExtensionContext, loader?: RequestyStatusLoader): DiscoveryUi {
  return {
    notify: (message, level) => ctx.ui.notify(`${COMMAND_NAME}: ${message}`, level),
    confirm: (title, message) => ctx.ui.confirm(title, message),
    setStatus: message => loader?.setMessage(message),
  }
}

/** RPC adapter: appends a newline on notify/status since RPC/ACP clients concatenate chunks. */
export function createRpcUi(ctx: ExtensionContext): DiscoveryUi {
  return {
    notify: (message, level) => ctx.ui.notify(`${COMMAND_NAME}: ${message}\n`, level),
    confirm: (title, message) => ctx.ui.confirm(title, message),
    setStatus: message => ctx.ui.notify(`${COMMAND_NAME}: ${message}\n`, 'info'),
  }
}

/**
 * Console adapter for non-interactive modes. Always confirms: print mode is
 * non-interactive, so the write proceeds without a confirmation dialog.
 */
export function createConsoleUi(): DiscoveryUi {
  return {
    notify: (message, level) => console.log(`[${level}] ${message}`),
    // eslint-disable-next-line @typescript-eslint/require-await -- must match the DiscoveryUi promise signature
    confirm: async () => true,
    setStatus: message => console.log(message),
  }
}

/** Re-reads models.json through Pi's model registry so new models are usable without /reload. */
export function createRefreshRegistry(ctx: ExtensionContext): RefreshModelsRegistry {
  return () =>
    ctx.modelRegistry.refresh({ allowNetwork: false }).then(result => {
      if (result.aborted || result.errors.size > 0) {
        const detail = [...result.errors.entries()].map(([id, error]) => `${id}: ${error.message}`).join(', ')
        throw new Error(detail || 'refresh aborted')
      }
    })
}

function createGetApiKey(ctx: ExtensionContext): GetApiKey {
  return providerId => ctx.modelRegistry.getApiKeyForProvider(providerId)
}
