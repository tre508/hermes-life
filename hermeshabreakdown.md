# Hermes Desktop App — Chat Implementation Breakdown

Target: the **Hermes desktop app** shipped from the Hermes Agent install at
`/home/gayzer/.hermes` — specifically the Electron app at
`/home/gayzer/.hermes/hermes-agent/apps/desktop`, the gateway that drives it
(`~/.hermes/hermes-agent/tui_gateway/`), and the shared protocol packages
(`@hermes/shared`). Investigation date: 2026-12-04.

Method: every layer ships as readable TypeScript/Python source on this machine,
so findings below come from direct source reads (file + line cited), not
decompilation. REA/Hopper was used earlier in the session on `/usr/bin/ls` per
the original request and is not applicable to this codebase — there is no
stripped binary carrying the chat UI.

Note on scope: the same gateway also drives a terminal client
(`hermes-agent/ui-tui`, React + Ink). The desktop app and the TUI share the
gateway wire protocol and several concepts (turn controller, reasoning policy,
tool lifecycle). Where the TUI clarifies a shared design, it is cited as
cross-evidence.

---

## 1. Chat architecture

### 1.1 Process topology (verified: `apps/desktop/electron/*`, `tui_gateway/ws.py`)

```
Electron main (electron/backend-child.ts, backend-health.ts)
  └─ spawns + supervises the Hermes gateway backend (Python)
       tui_gateway JSON-RPC server (newline-delimited JSON-RPC both ways;
       "gateway.ready" right after accept — ws.py:1-4)
       └─ drives agent turns (Python AIAgent) + persistence (SQLite sessions)
Electron renderer (React + Vite)
  └─ @hermes/shared GatewayClient → WebSocket /api/ws (JSON-RPC)
```

- The renderer never talks to the agent directly. It speaks JSON-RPC over one
  WebSocket to the gateway; the gateway runs agent turns and re-emits events
  (`ws.py` docstring: the WebSocket transport "reuses tui_gateway.server.dispatch
  verbatim so every RPC, slash command, approval flow and agent event takes the
  same handlers as Ink over stdio").
- Multi-gateway/multi-profile support: events carry `connectionId` + `profile`;
  the active source is resolved by `registryBackendScopeKey(connectionId,
  profile)` (`gateway-event/index.ts:214-217`).

### 1.2 Message representation (verified)

Internal model — `apps/desktop/src/lib/chat-messages/types.ts` (consumed
throughout): a `ChatMessage` is `{ id, role: 'user'|'assistant'|'system'|'tool',
parts: ChatMessagePart[], timestamp, pending?, hidden?, ... }`. A
`ChatMessagePart` is a tagged union (see `parts.ts`):

- `{ type: 'text', text, timestamp?, completedAt?, mediaSource?, sourceRowId?, storedTail? }`
- `{ type: 'reasoning', text, timestamp?, completedAt? }`
- `{ type: 'tool-call', toolCallId, toolName, args, result?, isError?, timestamp?, completedAt? }`
- image/media parts

Part-level timestamps/completedAt are what power the per-block "Thought for Xs"
and timeline markers. `storedTail` + `sourceRowId` support replay dedupe and
reconnect resumption (§4.4).

Durable state: the gateway persists sessions to SQLite (`persistence_sqlite`
tests; `store_handles.py` `_persistence_for`); the desktop rehydrates a
transcript from the stored session via `lib/chat-messages/hydration.ts` and
`reconciliation.ts`, then reconciles live stream state against stored rows.

### 1.3 Conversation state management (verified)

State lives in nanostores atoms, not a single mega-store:

- `$sessionStates` (`store/session-states.ts`) — per-runtime-session state:
  `busy`, `streamId`, `streamTurnId`, `turnLive`, `awaitingResponse`,
  `turnAdmissionId`, `interrupted`, `streaming`, `sawAssistantPayload`.
- Per-message content lives in an @assistant-ui external-store runtime; the
  bridge converts `ChatMessage[]` → `ThreadMessage` via `toRuntimeMessage()`
  (`lib/chat-runtime.ts:444`).
- Presentation prefs as tiny atoms: `$showReasoning`, `$reasoningCollapsedByDefault`
  (`store/reasoning-disclosure.ts`), `$showToolActivity` (`store/tool-activity`).
- Drafts/queues: `composer-draft-stash.ts`, `composer-queue.ts`,
  `composer-outbox.ts` — drafts survive session switches; queued prompts are
  drained on turn end.

The turn state machine is owned by the event dispatcher
(`app/session/hooks/use-message-stream/`) with per-session guards:

- `message.start` arms a turn (`turn_id` dedupe against reconnect replay,
  `#144609`); queued deltas from a dead previous turn are dropped, from a live
  steer are flushed (`message-stream.ts:145-200`).
- Every event is admitted through an execution-authority fence
  (`admitExecutionEvent`, `index.ts:116-147`) so late frames from a cancelled
  execution are dropped.
- Unscoped stream events attributed only via active-session fallback are
  dropped when the session has no live turn (`index.ts:248-265`, bug family
  `#43142`).

### 1.4 Frontend ↔ backend communication

- RPC: JSON-RPC requests/responses over the same WS (`REQUEST_TIMEOUT_MS`
  pattern in the shared client; TUI sibling sets 120s default).
- Events: gateway pushes `GatewayEvent { type, payload, session_id?,
  connectionId?, profile? }`. Streaming event families (from
  `gateway-event/index.ts:46-83`): `message.start|delta|interim|complete`,
  `thinking.delta`, `reasoning.delta|available`, `tool.generating|start|
  progress|complete`, `moa.reference|aggregating|progress|phase`,
  `subagent.*`, `todo.updated`, `session.info|updated`, `status.update`,
  `error`.
- Dedupe of redelivered frames: `app/gateway/gateway-event-dedupe.ts`.

---

## 2. Reasoning display

### 2.1 Reception (verified, both sides)

Server side (`tui_gateway/tool_progress.py`):
- `_emit_reasoning_delta` (ws.py:141) forwards the agent's reasoning token
  stream as `reasoning.delta`.
- `reasoning.available` is emitted via `_progress_reasoning` (tool_progress.py:406-409)
  **only when `_session_show_reasoning(sid)`** — the per-session
  `display.show_reasoning` config gates reasoning at the wire, so answer-only
  surfaces never receive it.
- Subagent thinking is stripped from `subagent.thinking` payloads when
  reasoning is hidden (tool_progress.py:484-487) — same policy, one line down.

Client side:
- `reasoning.delta` / `thinking.delta` → `turnController.recordReasoningDelta`
  (TUI) / `deps.appendReasoningDelta(sessionId, delta, queued, occurredAt)`
  (desktop, `message-stream.ts:112`).
- Text normalization: `coerceThinkingText()` (`lib/chat-runtime.ts:137`) —
  reasoning arrives as many small chunks (often per-token), so the coercer
  handles string/array/object payloads defensively before concatenation.

### 2.2 Separation from the answer (verified)

- Reasoning and answer are **separate part types in one assistant message**:
  `{type:'reasoning'}` vs `{type:'text'}`. The stream appends via
  `appendReasoningPart` / `appendAssistantTextPart` (`parts.ts:599-713`), which
  merge only into an open tail part **of the same type** — switching channels
  closes the current part and opens a new one ("a real timeline boundary",
  comment at `parts.ts:596-598`).
- At completion, `mergeFinalAssistantText()` (`parts.ts:477-556`) replaces
  provisional streamed text with the authoritative final while **keeping
  reasoning parts, except one the final fully covers** (reasoning ⊆ final).
  A short final ("Done.") must NOT swallow a longer reasoning block that merely
  starts with it (#61447) — asymmetric, exact-prefix check only.
- The TUI has the same rule in a different shape: `splitReasoning()` strips an
  inline `<think>`-style tag out of the live text before display
  (`turnController.scheduleStreaming`, turnController.ts:1081).

### 2.3 Expandable / collapsible sections (verified, `message-parts.tsx`)

The reasoning UI is `ThinkingDisclosure` + `ReasoningAccordionGroup`
(`components/assistant-ui/thread/message-parts.tsx:225-439`):

- Grouping: consecutive reasoning parts of one message are wrapped in a
  `ReasoningGroup`; the group computes earliest timestamp / latest completedAt
  across its parts and a per-block `timerKey = reasoning:<messageId>:<start>`,
  so a turn that thinks three separate times reports each block's own duration,
  not a running total.
- Header: "Thinking…" with a `shimmer` class while pending; finished it flips
  to "Thought for Xs" / "Thought briefly" via `useMeasuredDuration` — with a
  "quick" fallback when a whole-seconds round gives "0s".
- Liveness: while pending AND not user-toggled, the body shows a **live
  preview** (`max-h-40`, a real scroller). A `sawLivePreview` latch keeps the
  body expanded when the block settles, so the turn doesn't "jump" at
  completion; users who opt into collapsed-by-default
  (`$reasoningCollapsedByDefault`, persisted to localStorage) suppress the
  preview entirely; the first-run onboarding chat forces collapsed.
- Autoscroll: a `ResizeObserver` on the content (not the container) pins
  `scrollTop = scrollHeight` while the user is within 24px of the bottom —
  height-gated so sidebar resize doesn't force scroll reads (lines 283-328).
- Empty reasoning groups render nothing (encrypted/spinner-coerced reasoning,
  e.g. Opus max, carries no text — an empty header would be noise).
- Rendered body: `ReasoningTextPart` → `MarkdownTextContent` with
  `scratchpad` styling, `separateGluedReasoningBlocks()` to split blocks the
  model glued together.

TUI cross-evidence: reasoning display follows `getUiState().showReasoning` and
streams into a dedicated thinking segment (`turnController.recordReasoningDelta`,
turnController.ts:913-932) with its own 16ms batch timer.

---

## 3. Tool-call visualization

### 3.1 Detection and wire payloads (verified, `tui_gateway/tool_progress.py`)

- `tool.start` (`_on_tool_start`, line 283): `{tool_id, name, context,
  labels?, args?, args_text?}`. `context` is a short human preview; full args
  ride along "so the desktop's expanded tool row is complete while the tool
  runs" (comment, line 303). `args_text` only in verbose sessions, and it is
  **redacted** (`redact_sensitive_text`, force=True) and capped at
  1000 chars / 16 lines (`_cap_tui_verbose_text`) — unbounded tool text once
  OOM-killed the Ink render tree (#34095).
- `tool.complete` (`_on_tool_complete`, line 331): `{tool_id, name, args,
  labels?, result (JSON-parsed), duration_s?, summary?, inline_diff?,
  image_path?, todo_state?}`. Duration from per-session `tool_started_at`.
  `summary` is a per-tool human line (e.g. "Did 3 searches in 1.2s",
  `_SUMMARY_COUNTERS`).
- Emission policy: completions are emitted when tool progress display is on,
  OR when the result demands user attention — `success:false`, non-empty
  `error`, or non-zero `exit_code` (`_tool_result_needs_user`, line 215).
  The desktop mirrors this rule independently
  (`failedCallNeedsUser`, `message-parts.tsx:145-149`).
- `tool.progress` events add live output/risk badges to a running row;
  `tool.generating` opens a "drafting a tool call" claim.
- Ordering guard: `tool.started` is dropped on purpose — `_on_tool_start`
  already emitted the authoritative row with the stable id, and an id-less
  duplicate would make live view diverge from history (line 386).

### 3.2 Rendering (verified, desktop)

`ChainToolFallback` (`message-parts.tsx:151-201`) is the single router for a
tool-call part:

1. Todo tool calls are hoisted to the TodoPanel above the message content
   (return null here) — fed by `todo.updated` full-snapshot events.
2. Inter-agent `terminal` deliveries become "Messaged X" notices.
3. `react_to_message` renders nothing (the emoji landing on the bubble IS the UI).
4. Named cards: `clarify`, `delegate_task`, `image_generate`,
   `manage_catalog`, `manage_connections`, `set_theme`, `setup_beat`
   (`TOOL_CARDS` map, line 130). Each card falls back to the generic row when
   the call settled without a result or failed (e.g. `DelegateToolPart`,
   line 69).
5. `ToolFallback` generic row for everything else — gated by `$showToolActivity`
   (the display.tool_progress preference), except failed calls and cards which
   always render (line 196).

Execution states: `timestamp` (start) + `completedAt` (settle) drive pending
spinners/elapsed timers (`useElapsedSeconds`); "settled without a result"
(turn stopped mid-call, completion lost) is its own state
(`settledWithoutResult`, line 47) that only the generic row can express.

Errors: `toolCallFailed` reads `isError`, but failures carried inside `result`
are extracted by the card/row (the gateway deliberately puts the error in
`result`, not the top-level error flag — comments at lines 69-77, 140-144).

Markdown/streaming render of results: `markdown-text.tsx` family; code via
Shiki (`shiki-highlighter.tsx`, cached chunked highlighting); diffs via
`syntax-diff.tsx`/`diff-lines.tsx`; terminal output via `terminal-output.tsx`.

### 3.3 Parallel and sequential calls (verified)

- Every call is keyed by `tool_id` and merged via `upsertToolCall` (deps of the
  event handler); N concurrent calls each own a row — order of arrival, not
  numbering.
- Sequential association is by part order inside the assistant message: the
  tool-call part sits between the text parts that preceded and followed it, so
  narration → call → result → narration reads in timeline order (assistant-ui
  part stream; `mergeFinalAssistantText` even uses "last tool-call part" as the
  boundary that splits provisional from authoritative text, parts.ts:501).
- A "tool-only" assistant message (calls, no prose) is coalesced with its
  neighbours into one bubble by `coalesceToolOnlyAssistants`
  (`chat-runtime.ts:594`) with a `WeakMap` merge cache.
- Subagents (parallel fan-outs) are their own family: `subagent.*` events
  build a tree keyed by stable `subagent_id` (depth/parent/index ordering —
  the TUI's `upsertSubagent`, turnController.ts:1128-1207, documents the
  shared shape; desktop mirrors it in `store/subagents`).

---

## 4. Real-time streaming

### 4.1 Protocol (verified, `tui_gateway/ws.py`)

- Transport: WebSocket `/api/ws`, newline-delimited JSON-RPC **both ways**;
  `gateway.ready` right after accept. stdio transport uses the identical wire
  format.
- **Token coalescing at the source** (ws.py:127-132): `message.delta`,
  `reasoning.delta`, `thinking.delta` are buffered per transport and flushed on
  a 33ms timer (`_TOKEN_COALESCE_S ≈ 30fps`). "Anything a client must see
  promptly (tool/approval/status/completion) is non-streaming and flushes the
  buffer ahead of itself, so ordering is preserved" — buffered tokens are
  always sent as a batch *prefix* before any subsequent frame
  (`write_many_async`, lines 260-272). Rationale comment: one loop wakeup per
  token competes with the agent turn for the GIL.

### 4.2 Event ingestion (verified, `gateway-event/index.ts`)

Ordered family handlers, first taker wins (`HANDLERS`, line 87): lifecycle →
free-tier → onboarding → session-info → deferred-pick → session-updated →
control → **message-stream** → tool-progress → tool → input-request →
desktop-bridge → plugin-card → status. Guards before dispatch:

- session routing (`resolveGatewayEventSessionId`: explicit sid, active-session
  pin, unscoped-stream pins per concurrent stream — `#46194/#62823`),
- execution authority admission (stamped late frames dropped),
- stale-straggler drop when the attributed session has no live turn,
- "drafting tool" claim retirement on any output event,
- compaction-resume reconciliation.

### 4.3 Partial message assembly (verified, `message-stream.ts` + `parts.ts`)

Turn lifecycle: `message.start` → deltas (batched, queued then flushed) →
`message.interim` (seals the current streamed text into its own bubble —
the desktop equivalent of the TUI's `flushStreamingSegment` + 
`finalizeInterimAssistantMessage`) → `message.complete` (authoritative final).

Assembly rules that make it correct:

- **Queue-then-flush**: deltas land in a per-session queue; a flush publishes
  them as part appends. `message.start` decides whether leftover queued deltas
  belong to a live steer (flush) or a dead turn (drop).
- **Reconnect replay**: `consumeStoredTail` (`parts.ts:644`) subtracts what a
  reloaded stored reply already shows from incoming deltas — offset-stamped
  segments survive chunk loss (`segment-identity.ts`, `segmentStamp`).
- **Final merge**: `mergeFinalAssistantText` (§2.2) — exact-prefix strips of
  cumulative terminal frames, per-tool-boundary suffix handling, reasoning
  coverage rule, empty-final keeps streamed drafts (#95514).
- **Dedupe**: repeated identical rows collapse by `sourceRowId`+text
  (`dedupeRepeatedRowText`); the "tool_calls row then stop row with identical
  prose" provider pattern folds only across a tool call
  (`dedupeRepeatedTextInText`, parts.ts:442-462).
- **Interrupted turns**: `finalizeInterruptedMessages` (parts.ts:570) drops
  empty pending placeholders and stamps `completedAt` on open parts when Stop
  or `running=false` settles the turn.

### 4.4 Rendering pipeline / perf notes (verified)

- `MESSAGE_PARTS_COMPONENTS` is a **module-level constant** (line 477) so
  `MessagePrimitive.Parts`' memo never invalidates per delta — "a big chunk of
  the per-delta work" came from a fresh components object (comment, 470-476).
- Visible-window rendering: `transcript-window.tsx` + `use-messages-below.ts`
  + `fixed-row-window.ts` render only the on-screen slice; `use-sticky-prompt-clip`
  keeps the composer pinned; scroll restoration via `list-session-scroll` /
  `timeline-position`.
- Streaming markdown: `markdown-text.stream` handling renders text
  incrementally; Shiki highlighting is chunk-cached (`shiki-chunk-boundary.tsx`).
- Enter animations via `useEnterAnimation(messageRunning, timerKey)`; shimmer
  class on live labels; `styles.css` carries the disclosure opacity fade
  (~0.67 at rest → 1 on hover/focus).

---

## 5. UI implementation

### 5.1 Stack and component inventory (verified)

- Electron + electron-builder (`electron-builder.config.cjs`), Vite + React +
  TypeScript + Tailwind (`styles.css`, `data-slot="aui_*"` conventions).
- Chat built on **@assistant-ui/react** primitives (`MessagePrimitive.Parts`,
  `useAuiState`, `useMessagePartText/Reasoning`) fed by a custom external-store
  runtime whose messages come from the gateway event pipeline.

Key files (`apps/desktop/src/`):

| Area | Files |
|---|---|
| Event pipeline | `app/session/hooks/use-message-stream/**` (`gateway-event/index.ts`, `message-stream.ts`, `tools.ts`, `types.ts`), `lib/gateway-events.ts`, `app/gateway/gateway-event-dedupe.ts` |
| Message model | `lib/chat-messages/**` (`types.ts`, `parts.ts`, `hydration.ts`, `reconciliation.ts`, `tool-parts.ts`, `tool-result-preservation` tests) |
| Runtime bridge | `lib/chat-runtime.ts` (`toRuntimeMessage`, `coerceThinkingText`, `coalesceToolOnlyAssistants`, `createToolMergeCache`) |
| Transcript UI | `components/assistant-ui/thread/**` (`index.tsx`, `list.tsx`, `message-parts.tsx`, `timeline-*.ts*`, `transcript-window.tsx`, `assistant-message.tsx`, `status.tsx`) |
| Tool cards | `components/assistant-ui/tool/**` (`approval.tsx`, `delegate.tsx`, `fallback.tsx`, `run-summary.ts`), `clarify/`, `connector-tool.tsx`, `catalog-install-tool.tsx`, `mcp-setup-tool.tsx`, `setup-beat/` |
| Markdown/code | `markdown-text*.tsx` (9 focused variants), `shiki-*.tsx`, `syntax-diff.tsx`, `compact-markdown.tsx` |
| Composer | `components/chat/composer-dock.ts`, `store/composer*.ts` (draft stash, outbox, queue, status) |
| State | `store/session.ts`, `store/session-states.ts`, `store/reasoning-disclosure.ts`, `store/tool-activity.ts`, `store/todos.ts`, `store/subagents.ts` |
| Electron shell | `electron/backend-child.ts` (gateway spawn/supervision), `backend-health.ts`, `app-updater.ts`, `browser-windows.ts` |

### 5.2 Component hierarchy (chat pane)

```
SessionPane / ChatView (app/chat/session-view)
└─ assistant-ui Thread (external-store runtime)
   ├─ ThreadMessages (list.tsx — windowed, timeline rail + timestamps)
   │   └─ per message: UserMessage | AssistantMessage | SystemMessage
   │        └─ MessagePrimitive.Parts components = MESSAGE_PARTS_COMPONENTS
   │             ├─ ReasoningGroup → ThinkingDisclosure → MarkdownTextContent (scratchpad)
   │             ├─ Text → TimelineMarkdownText → MarkdownText (+ MEDIA: tags, artifacts)
   │             ├─ ToolGroup → ToolGroupSlot
   │             └─ tool-call → ChainToolFallback → card or ToolFallback row
   ├─ StatusRows / run-summary (activity, approvals, compaction, billing)
   ├─ TodoPanel (hoisted todo tool state)
   └─ ComposerDock (draft stash, queue, attachments, voice, model/reasoning pickers)
```

Lifecycle: gateway events mutate nanostore session state → the external-store
runtime re-imports messages → assistant-ui primitives render diffed parts →
memoized leaf components (constant components map, stable timer keys) keep
per-delta cost bounded.

### 5.3 Styling and animation mechanisms

- Tailwind utilities + CSS custom properties; `data-slot` attributes for
  targeted styling (`aui_thinking-disclosure`, `aui_thinking-body`).
- Animations: `shimmer` class on pending labels; `useEnterAnimation` for
  block entrance; disclosure opacity fade in `styles.css`; haptics on stream
  start (`triggerHaptic('streamStart')`, message-stream.ts:188); completion
  sound + vibe-hearts on turn success (`playCompletionSound`, `burstVibeHearts`).
- Timestamps: `TimelineTimestamp` per part, config `display.timestamps`
  (`store/display-timestamps.ts`), same HH:MM shape as the CLI (#41531).

---

## 6. Architectural diagram

```
+---------------------------------------------------------------+
| Electron main (apps/desktop/electron)                         |
|  backend-child: spawn/supervise gateway | health | updater    |
+-------------------------------+-------------------------------+
                                | JSON-RPC over WebSocket /api/ws
+-------------------------------v-------------------------------+
| Renderer (React + Vite, @assistant-ui/react)                  |
|  useMessageStream → gateway-event dispatcher (ordered fams)   |
|    ├─ message-stream.ts  (start/delta/interim/complete, moa)  |
|    ├─ tools.ts           (tool.generating/start/progress/…)   |
|    └─ sessionStates (nanostores) → external-store runtime     |
|  assistant-ui thread → message-parts.tsx renderers            |
+---------------------------------------------------------------+
                                |
+-------------------------------v-------------------------------+
| Gateway (tui_gateway, Python)                                 |
|  ws.py  — NDJSON-RPC transport, 33ms token coalescer          |
|  tool_progress.py — tool lifecycle, redaction+caps, policies  |
|  agent_callbacks.py — agent event wiring, subagent mirrors    |
|  persistence — SQLite sessions/messages/todo snapshots        |
+-------------------------------+-------------------------------+
                                | in-process agent turn
                        +-------v--------+
                        | AIAgent (Python)|
                        +----------------+
```

## 7. Event-flow diagram (one streaming turn)

```
Agent            Gateway                    Desktop renderer
 | turn starts     |                            |
 |-----------------> message.start ----------->| arm turn (turn_id dedupe),
 |                  |                            | drop/flush queued deltas
 | reasoning tok    |                            |
 |-----------------> reasoning.delta (33ms      | appendReasoningDelta →
 |                  |   coalesced batch) ------->| reasoning part grows,
 |                  |                            | "Thinking…" shimmer
 | tool call        |                            |
 |-----------------> tool.start {tool_id,args} -> row appears (pending timer)
 | tool runs        |                            |
 |-----------------> tool.progress/risk -------> live preview on row
 |                  |                            |
 | result           |                            |
 |-----------------> tool.complete {result,     | upsertToolCall → settle,
 |                  |   duration_s,summary} ----> card or generic row
 | narration tok    |                            |
 |-----------------> message.delta -------------> text part grows (new part
 |                  |                            |  after reasoning/tool)
 |-----------------> message.interim -----------> seal interim bubble
 | final text       |                            |
 |-----------------> message.complete ----------> mergeFinalAssistantText:
 |                  |                            |  keep reasoning unless
 |                  |                            |  final covers it; dedupe
 |                  |                            |  optimistic replay
 |                  | todo.updated (if todo) ----> TodoPanel snapshot
 |                  | status.update -------------> statusbar/session dot
```

## 8. Technical implementation blueprint (recreate it)

1. **Transport.** One JSON-RPC WebSocket per backend; newline-delimited frames;
   `gateway.ready` on accept. Define event families explicitly and give
   streaming token events a server-side 30fps coalescer with
   flush-before-any-other-frame ordering.
2. **Agent callbacks.** Wire agent-internal callbacks (token, reasoning token,
   tool start/complete/progress, todo snapshot, subagent tree) to named wire
   events; attach stable ids (`tool_call_id`, `turn_id`, `subagent_id`) at the
   source — clients key everything off them.
3. **Tool events.** `tool.start` carries context preview + full args (+verbose
   redacted/capped text). `tool.complete` carries parsed result, duration,
   per-tool summary, inline diff, error-inside-result convention, and a
   needs-user policy (`success:false | error | exit_code≠0`).
4. **Reasoning policy.** Gate reasoning at the wire with a per-session
   `show_reasoning`; never send reasoning to answer-only clients; strip it from
   subagent mirrors under the same flag.
5. **Client message model.** Ordered `parts` array with per-part
   `timestamp`/`completedAt`. Text/reasoning/tool/media as tagged unions.
   Append rules: same-type tail merging; channel switch closes the part.
6. **Turn lifecycle.** `start → deltas → interim (seal) → complete (authoritative)`.
   `start` must dedupe on `turn_id`, and decide flush-vs-drop for queued deltas
   by turn liveness. `complete` merges final text with exact-prefix stripping
   only; keeps reasoning unless fully covered; never trust an empty final.
7. **Correctness rails.** Execution-authority fence per (connection, profile,
   session); replay dedupe; stored-tail consumption with segment offsets;
   duplicate-row folding only across tool boundaries; interrupted-turn
   finalize that stamps `completedAt`.
8. **Reasoning UI.** Group consecutive reasoning parts; one disclosure per
   group with: shimmer while pending, measured per-block duration ("Thought
   for Xs", "briefly" for <1s), live preview capped (max-height + autoscroll
   via ResizeObserver + 24px relock), settle latch so completion doesn't
   collapse what the user was reading, collapsed-by-default preference, empty
   groups render nothing.
9. **Tool UI.** Single router: hoisted panels (todos) → special notices →
   named cards → generic row. Cards fall back to the generic row on failure or
   settle-without-result. Visibility pref gates the tool feed, never failures
   or cards. Pending = has timestamp, no completedAt.
10. **Render performance.** Module-level component map for the parts renderer;
    windowed transcript; chunk-cached syntax highlighting; per-block timer
    registry keyed by (messageId, partIndex); nanostore selectors that return
    stable references (shallow-compare usage objects).
11. **State layer.** Tiny atoms per concern (session states, prefs, todos,
    subagents, billing, compaction) instead of one store; drafts and queues
    persisted per session; optimistic user bubble with backend ack.
12. **Shell.** Electron main owns backend lifecycle (spawn, health, claim,
    restart, updater); renderer holds zero backend-management logic.

## 9. Verified vs assumed

**Verified this session (source read, file:line cited above):**
Electron/gateway topology (`electron/*` listing, `ws.py` header + coalescer),
event families and dispatcher (`gateway-event/index.ts`), message-stream
handlers (`message-stream.ts`), turn/reasoning/tool controllers
(`turnController.ts`, TUI cross-evidence), reasoning wire gating and tool
lifecycle + redaction caps (`tool_progress.py` full file), message part model
and merge/dedupe rules (`lib/chat-messages/parts.ts` full file),
`coerceThinkingText` (`chat-runtime.ts`), reasoning/tool rendering components
(`message-parts.tsx` full file), component inventory (`components/assistant-ui`,
`lib/chat-messages`, `store/` listings), reasoning prefs
(`store/reasoning-disclosure.ts`), TUI protocol client (`gatewayClient.ts`).

**Assumed / not verified this session:**
- Exact behaviour of `session.ts` / `session-states.ts` internals (listed and
  cross-referenced from their consumers; not line-read).
- The SQLite persistence schema (inferred from `persistence_sqlite` test tree
  and `store_handles.py` usage, not schema-dumped).
- Build/packaging specifics of `electron-builder.config.cjs`.
- Minor display artifacts in two read-backs earlier in the session
  (transcript tool output showed mangled characters in isolated lines); the
  cited line numbers were re-derived from clean reads and the surrounding
  logic is internally consistent, but treat any single quoted line with
  1-line tolerance.

Superseded: the previous version of this file documented a different app
(Hermes Life, `/home/gayzer/Apps/hermes-life`) — that investigation was
misdirected; its content is replaced by this document.
