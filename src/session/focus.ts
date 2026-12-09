import type { NativeModule } from '../native.js'
import { offThread } from './native-async.js'
import { FocusError } from './errors.js'
import type { FocusFailure } from './errors.js'
import type { UserActivityGuard } from './user-activity.js'

export type FocusStrategy = 'strict' | 'best_effort' | 'none' | 'prepare_display'

export interface FocusController {
  beginDispatch(): void
  strategyFor(tool: string, args: Record<string, unknown>): FocusStrategy
  /**
   * v7.5: `options.force` skips the user-active guard (callers that already applied
   * it pass force: true); without it, an activation that would change the frontmost
   * app while the user is active throws `user_active`.
   */
  ensure(
    target: { bundleId?: string; windowId?: number },
    strategy: FocusStrategy,
    options?: { tool?: string; force?: boolean },
  ): Promise<{ hiddenBundleIds?: string[] }>
  hiddenBundleIds(): string[] | undefined
  /** 7.6.1: apps hidden by prepare_display in this session that nothing has unhidden since. */
  stillHidden(): string[]
  /** 7.6.1: the agent (or a person) unhid an app; stop tracking it. */
  forgetHidden(bundleId: string): void
  /** 7.6.1: unhide everything prepare_display hid and nothing restored; called when the session closes. */
  restoreHidden(): string[]
  /**
   * 8.0: the keyboard may be somewhere the frontmost app does not say (the status card took it for a question with a
   * field). The next `ensure` with a target activates it even when it is already frontmost.
   */
  refocusNext(): void
}

function defaultStrategy(tool: string): FocusStrategy {
  return ['type', 'key', 'hold_key', 'set_value', 'fill_form'].includes(tool)
    ? 'strict'
    : 'best_effort'
}

/** Extracted focus acquisition and prepare-display state machine. */
export function createFocusController(options: {
  native: NativeModule
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  sleep(milliseconds: number): Promise<void>
  /** v7.5 (R4): refuse activation while the user is active. */
  guard?: UserActivityGuard
}): FocusController {
  const native = options.native
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  let dispatchHiddenBundleIds: string[] | undefined
  const hiddenByPrepare = new Set<string>()
  let refocusPending = false

  const keepVisibleBundles = (): string[] => {
    if (env.COMPUTER_USE_PREPARE_KEEP_VISIBLE) {
      return env.COMPUTER_USE_PREPARE_KEEP_VISIBLE.split(',').map(value => value.trim()).filter(Boolean)
    }
    if (platform === 'win32') return ['explorer.exe']
    if (platform === 'linux') return ['gnome-shell', 'gnome-terminal', 'xterm']
    return [env.__CFBundleIdentifier || env.TERM_PROGRAM_BUNDLE_ID || 'com.apple.Terminal']
  }

  const failure = (
    requestedBundleId: string,
    requestedWindowId: number | null,
    frontmostBefore: string | null,
    frontmostAfter: string | null,
    activationAttempted: boolean,
  ): FocusFailure => {
    const runningApp = native.listRunningApps().find(entry => entry.bundleId === requestedBundleId)
    const targetWindowVisible = requestedWindowId == null
      ? null
      : native.getWindow(requestedWindowId)?.isOnScreen ?? false
    const suggestedRecovery: FocusFailure['suggestedRecovery'] =
      requestedWindowId != null && targetWindowVisible ? 'activate_window'
        : runningApp?.isHidden ? 'unhide_app'
          : 'open_application'
    return {
      error: 'focus_failed',
      requestedBundleId,
      requestedWindowId,
      frontmostBefore,
      frontmostAfter,
      targetRunning: Boolean(runningApp),
      targetHidden: runningApp?.isHidden ?? false,
      targetWindowVisible,
      activationAttempted,
      suggestedRecovery,
    }
  }

  return {
    beginDispatch() { dispatchHiddenBundleIds = undefined },
    strategyFor(tool, args) {
      const value = args.focus_strategy
      return value === 'strict' || value === 'best_effort' || value === 'none'
        || value === 'prepare_display'
        ? value
        : defaultStrategy(tool)
    },
    async ensure(target, strategy, ensureOptions) {
      if (strategy === 'none' || !target.bundleId) return {}
      if (!ensureOptions?.force && options.guard && native.getFrontmostApp()?.bundleId !== target.bundleId) {
        options.guard.check({
          tool: ensureOptions?.tool ?? 'activation',
          wouldDo: `activate ${target.bundleId}${strategy === 'prepare_display' ? ' and hide other apps' : ''}`,
          pidPossible: false,
        })
      }
      let hiddenBundleIds: string[] | undefined
      if (strategy === 'prepare_display') {
        hiddenBundleIds = native.prepareDisplay(target.bundleId, keepVisibleBundles()).hiddenBundleIds
        dispatchHiddenBundleIds = hiddenBundleIds
        for (const id of hiddenBundleIds ?? []) hiddenByPrepare.add(id)
        await options.sleep(50)
      }

      const frontmostBefore = native.getFrontmostApp()?.bundleId ?? null
      const refocus = refocusPending
      refocusPending = false
      if (frontmostBefore === target.bundleId) {
        if (strategy === 'strict' && target.windowId != null
          && !native.getWindow(target.windowId)?.isOnScreen) {
          refocusPending = refocus // still owed to the next call that reaches the target
          throw new FocusError(failure(
            target.bundleId, target.windowId, frontmostBefore, frontmostBefore, false,
          ))
        }
        if (!refocus) return { hiddenBundleIds }
      }

      const runningApp = native.listRunningApps().find(app => app.bundleId === target.bundleId)
      if (runningApp?.isHidden) {
        native.unhideApp(target.bundleId)
        await options.sleep(100)
      }
      await offThread(native, 'activateApp', target.bundleId, 2000)
      await options.sleep(80)
      if (target.windowId != null) {
        try { await offThread(native, 'activateWindow', target.windowId) } catch { /* best effort */ }
        await options.sleep(80)
      }
      const frontmostAfter = native.getFrontmostApp()?.bundleId ?? null
      if (strategy === 'strict' && frontmostAfter !== target.bundleId) {
        throw new FocusError(failure(
          target.bundleId, target.windowId ?? null,
          frontmostBefore, frontmostAfter, true,
        ))
      }
      return { hiddenBundleIds }
    },
    hiddenBundleIds() {
      return dispatchHiddenBundleIds ? [...dispatchHiddenBundleIds] : undefined
    },
    refocusNext() { refocusPending = true },
    stillHidden() { return [...hiddenByPrepare] },
    forgetHidden(bundleId) { hiddenByPrepare.delete(bundleId) },
    restoreHidden() {
      const restored: string[] = []
      for (const id of [...hiddenByPrepare]) {
        try { if (native.unhideApp(id)) restored.push(id) } catch { /* best effort: the app may have quit */ }
        hiddenByPrepare.delete(id)
      }
      return restored
    },
  }
}
