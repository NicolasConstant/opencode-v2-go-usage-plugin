/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { Plugin } from "@opencode/plugin/tui"
import type { Context as TuiContext } from "@opencode/plugin/tui/context"
import type { Accessor } from "solid-js"
import { Show, createEffect, createMemo, createRoot, createSignal, onCleanup, untrack } from "solid-js"

type WindowKey = "rolling" | "weekly" | "monthly"

type UsageWindow = {
  status: string
  percent: number
  resetsAt: number | null
}

type GoUsage = Partial<Record<WindowKey, UsageWindow>>

type FetchState =
  | { kind: "loading" }
  | { kind: "noauth" }
  | { kind: "ready"; usage: GoUsage }
  | { kind: "error"; message: string }

const USAGE_URL = "https://opencode.ai/inference/go/v1/usage"
const GO_PROVIDER_ID = "opencode-go"
const POLL_MS = 60_000
const MAX_BACKOFF_MS = 5 * 60_000
const FETCH_TIMEOUT_MS = 10_000
const WARN_PERCENT = 50
const DANGER_PERCENT = 90

const WINDOWS: ReadonlyArray<{ key: WindowKey; label: string }> = [
  { key: "rolling", label: "5h" },
  { key: "weekly", label: "wk" },
  { key: "monthly", label: "mo" },
]

const REFRESH_EVENTS: ReadonlySet<string> = new Set([
  "session.usage.updated",
  "session.step.ended",
  "session.execution.succeeded",
])

class MissingCredentialError extends Error {
  constructor() {
    super("no OpenCode Go credential")
  }
}

type NativeLimitsResult = {
  data?: {
    go?: Record<string, { percent?: unknown; limited?: unknown; resetsAt?: unknown }>
  }
}

async function readNativeMeters(context: TuiContext): Promise<GoUsage | undefined> {
  const client = context.client as {
    experimental?: { usage?: { limits?: unknown } }
  }
  const limits = client?.experimental?.usage?.limits
  if (typeof limits !== "function") return undefined
  try {
    const location = context.location ?? context.data.location.default()
    const call = limits.bind(client.experimental!.usage)
    const result = (await (location ? call({ location }) : call(undefined))) as NativeLimitsResult
    const go = result?.data?.go
    if (!go || typeof go !== "object") return undefined
    const out: GoUsage = {}
    for (const { key } of WINDOWS) {
      const meter = go[key]
      if (!meter || typeof meter.percent !== "number" || !Number.isFinite(meter.percent)) continue
      out[key] = {
        status: meter.limited === true ? "rate-limited" : "ok",
        percent: Math.max(0, Math.min(100, meter.percent)),
        resetsAt:
          typeof meter.resetsAt === "number" && Number.isFinite(meter.resetsAt) ? meter.resetsAt : null,
      }
    }
    return out.rolling || out.weekly || out.monthly ? out : undefined
  } catch {
    return undefined
  }
}

async function readGoKey(context: TuiContext): Promise<string | undefined> {
  const client = context.client as {
    credential?: { list?: () => Promise<Array<any>> }
  }
  if (typeof client?.credential?.list !== "function") return undefined
  const credentials = await client.credential.list()
  const active = (integrationID: string) =>
    credentials.find((entry) => entry?.integrationID === integrationID && entry.active === true)?.value
  const value = active(GO_PROVIDER_ID) ?? active("opencode")
  if (value?.type === "oauth" && typeof value.access === "string" && value.access.length > 0) {
    return value.access
  }
  if (value?.type === "key" && typeof value.key === "string" && value.key.length > 0) {
    return value.key
  }
  return undefined
}

async function fetchRemoteUsage(context: TuiContext): Promise<GoUsage> {
  const key = await readGoKey(context)
  if (!key) throw new MissingCredentialError()
  const response = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    let message = `HTTP ${response.status}`
    try {
      const body = (await response.json()) as { error?: { message?: unknown } } | null
      const detail = body?.error?.message
      if (typeof detail === "string" && detail.length > 0) message = `${message}: ${detail}`
    } catch {}
    throw new Error(message)
  }
  const body = (await response.json()) as { usage?: Record<string, any> }
  const usage = body?.usage
  const out: GoUsage = {}
  for (const { key: windowKey } of WINDOWS) {
    const window = usage?.[windowKey]
    if (!window || typeof window.percent !== "number" || !Number.isFinite(window.percent)) continue
    const resetsAt = typeof window.resetsAt === "string" ? Date.parse(window.resetsAt) : NaN
    out[windowKey] = {
      status: typeof window.status === "string" ? window.status : "ok",
      percent: Math.max(0, Math.min(100, window.percent)),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    }
  }
  if (!out.rolling && !out.weekly && !out.monthly) throw new Error("unexpected usage response")
  return out
}

function formatPercent(percent: number): string {
  if (percent <= 0) return "0%"
  if (percent < 1) return "<1%"
  return `${Math.round(percent)}%`
}

function formatRemaining(resetsAt: number | null): string {
  if (resetsAt == null) return "--"
  const remaining = resetsAt - Date.now()
  if (remaining <= 0) return "now"
  const minutes = Math.ceil(remaining / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.ceil(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.ceil(hours / 24)}d`
}

function severity(window: UsageWindow): "ok" | "warn" | "danger" {
  if (window.status === "rate-limited" || window.status === "limited") return "danger"
  if (window.percent >= DANGER_PERCENT) return "danger"
  if (window.percent >= WARN_PERCENT) return "warn"
  return "ok"
}

function severityColor(window: UsageWindow, theme: TuiContext["theme"]) {
  const feedback = theme.text.feedback
  if (severity(window) === "danger") return feedback.error.base
  if (severity(window) === "warn") return feedback.warning.base
  return feedback.success.base
}

function summaryText(usage: GoUsage): string {
  return WINDOWS.map(({ key, label }) => {
    const window = usage[key]
    return window ? `${label} ${formatPercent(window.percent)}` : null
  })
    .filter(Boolean)
    .join(" · ")
}

function activeProviderID(context: TuiContext, sessionID: string | undefined): string | undefined {
  const fromSession = sessionID ? context.data.session.get(sessionID)?.model?.providerID : undefined
  return fromSession ?? context.ui.model.current()?.providerID
}

function statusText(state: FetchState): string {
  if (state.kind === "error") return state.message
  if (state.kind === "loading") return "loading…"
  return ""
}

function UsageRow(props: { label: string; window?: UsageWindow; theme: TuiContext["theme"] }) {
  const theme = props.theme
  const percent = () => (props.window ? Math.max(0, Math.min(100, props.window.percent)) : 0)
  const color = () => (props.window ? severityColor(props.window, theme) : theme.text.muted)
  const track = () => theme.border?.base ?? theme.background?.raised?.base ?? color()
  return (
    <box flexDirection="row" width="100%" gap={1} alignItems="center">
      <text fg={color()} width={2}>{props.label}</text>
      <box height={1} flexGrow={1} flexDirection="row">
        <box flexGrow={Math.max(percent(), 0.01)} backgroundColor={color()} />
        <box flexGrow={Math.max(100 - percent(), 0.01)} backgroundColor={track()} />
      </box>
      <text fg={color()} width={4}>{props.window ? formatPercent(props.window.percent) : "--%"}</text>
      <text fg={theme.text.muted} width={5}>{props.window ? `↻ ${formatRemaining(props.window.resetsAt)}` : ""}</text>
    </box>
  )
}

function GoUsagePanel(props: { context: TuiContext; state: Accessor<FetchState> }) {
  const theme = props.context.theme
  const usage = createMemo(() => {
    const current = props.state()
    return current.kind === "ready" ? current.usage : null
  })
  return (
    <box flexDirection="column" gap={1} paddingTop={1}>
      <text fg={theme.text.base} attributes={TextAttributes.BOLD}>Go Usage</text>
      <Show when={usage()} fallback={<text fg={theme.text.muted}>{statusText(props.state())}</text>}>
        {(u) => (
          <box flexDirection="column" gap={1}>
            {WINDOWS.map(({ key, label }) => (
              <UsageRow label={label} window={u()[key]} theme={theme} />
            ))}
          </box>
        )}
      </Show>
    </box>
  )
}

export default Plugin.define({
  id: "go-usage",
  setup(context) {
    let forceRefresh: () => Promise<void> = async () => {}
    let readState: () => FetchState = () => ({ kind: "loading" })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "go-usage.refresh",
          title: "Refresh Go usage",
          group: "Go Usage",
          palette: true,
          slash: { name: "gousage" },
          run: async () => {
            await forceRefresh()
            const current = readState()
            if (current.kind === "loading") return
            const message =
              current.kind === "ready"
                ? summaryText(current.usage)
                : current.kind === "noauth"
                  ? "No OpenCode Go credential. Run /connect to sign in."
                  : current.message
            context.ui.toast.show({
              title: "Go usage",
              message,
              variant: current.kind === "ready" ? "success" : "error",
            })
          },
        },
      ],
    }))

    const disposeRoot = createRoot((rootDispose) => {
      const [state, setState] = createSignal<FetchState>({ kind: "loading" })

      let disposed = false
      let inFlight: Promise<void> | undefined
      let queued = false
      let pollMs = POLL_MS
      let pollTimer: ReturnType<typeof setTimeout> | undefined
      let wasReady = false

      const providerID = createMemo(() => context.ui.model.current()?.providerID)

      async function runRefresh(force: boolean) {
        if (!force && providerID() !== GO_PROVIDER_ID) return
        try {
          // Newer OpenCode servers expose the Go meters through the client, so no
          // credential round-trip is needed; the documented remote endpoint backs up older ones.
          const usage = (await readNativeMeters(context)) ?? (await fetchRemoteUsage(context))
          if (disposed) return
          pollMs = POLL_MS
          wasReady = true
          setState({ kind: "ready", usage })
        } catch (error) {
          if (disposed) return
          if (error instanceof MissingCredentialError) {
            setState({ kind: "noauth" })
            return
          }
          pollMs = Math.min(pollMs * 2, MAX_BACKOFF_MS)
          const message = error instanceof Error ? error.message : "Go usage unavailable"
          setState({ kind: "error", message })
          if (wasReady) {
            wasReady = false
            context.ui.toast.show({ title: "Go usage", message, variant: "error" })
          }
        } finally {
          if (!disposed) context.renderer.requestRender()
        }
      }

      function refresh(force = false): Promise<void> {
        if (inFlight) {
          queued = queued || force
          return inFlight
        }
        inFlight = runRefresh(force).finally(() => {
          inFlight = undefined
          if (queued && !disposed) {
            queued = false
            void refresh(true)
          }
        })
        return inFlight
      }

      const scheduleNext = () => {
        clearTimeout(pollTimer)
        pollTimer = setTimeout(() => {
          void refresh().then(() => {
            if (!disposed) scheduleNext()
          })
        }, pollMs)
      }

      createEffect(() => {
        if (providerID() === GO_PROVIDER_ID) untrack(() => void refresh())
      })
      scheduleNext()

      const stopEvents = context.data.listen(({ details }) => {
        if (REFRESH_EVENTS.has(details.type)) void refresh()
      })

      context.ui.slot({
        append: "sidebar.content",
        render: ({ sessionID }) => (
          <Show
            when={activeProviderID(context, sessionID) === GO_PROVIDER_ID && state().kind !== "noauth"}
            fallback={<box />}
          >
            <GoUsagePanel context={context} state={state} />
          </Show>
        ),
      })

      forceRefresh = () => refresh(true)
      readState = () => state()

      onCleanup(() => {
        disposed = true
        clearTimeout(pollTimer)
        stopEvents()
      })

      return rootDispose
    })

    return () => disposeRoot()
  },
})
