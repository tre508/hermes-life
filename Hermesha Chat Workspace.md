# Hermesha — Chat Workspace UI Design & Interaction Specification

**Design reference:** ChatGPT  
**Interaction model:** General-purpose conversational AI with integrated autonomous agent execution.  
**Primary purpose:** Communicate with Hermes, initiate tasks, follow agent activity, provide context and receive results through one coherent conversation.

The Chat tab should follow the same design philosophy established for Projects. Where Projects should closely resemble Visual Studio Code, Chat should closely resemble ChatGPT, extended to accommodate Hermes' existing agent capabilities.

The interface must not become an agent monitoring dashboard with a message input attached to it. Agent activity should be integrated naturally into the conversation.

## 1. Primary workspace wireframe

### Active conversation

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ H  Hermesha       Chat    Projects                       Search       Account  ··· │
├──────────────────────────┬──────────────────────────────────────────────────────────┤
│                          │                                                         │
│  ◫     Hermesha          │ Hermes ▾                                            ··· │
│                          │                                                         │
│  ＋ New chat             │                                                         │
│  ⚲ Search chats         │       ┌─────────────────────────────────────────────┐   │
│                          │       │ Review the logging configuration and       │   │
│                          │       │ update it to include timestamps.            │   │
│  CONVERSATIONS           │       │                                             │   │
│                          │       │ 📁 hermes-life                              │   │
│  Today                   │       └─────────────────────────────────────────────┘   │
│  Logging configuration   │                                              Copy Edit  │
│  Research notes          │                                                         │
│  General discussion      │   ◇ Hermes                                              │
│                          │                                                         │
│  Yesterday              │   I'll inspect the existing configuration and update     │
│  System architecture     │   the relevant files.                                   │
│  Document review         │                                                         │
│  Personal planning       │   ┌─────────────────────────────────────────────────┐   │
│                          │   │ ▸ Reasoning summary                    3s      │   │
│  Previous 7 days         │   └─────────────────────────────────────────────────┘   │
│  Workspace analysis      │                                                         │
│  Application design      │   ┌─────────────────────────────────────────────────┐   │
│                          │   │ ▸ Read project files                  Done ✓   │   │
│                          │   └─────────────────────────────────────────────────┘   │
│                          │                                                         │
│                          │   ┌─────────────────────────────────────────────────┐   │
│                          │   │ ▾ Update logging configuration       Running  │   │
│                          │   │   Editing config/logging.py...                 │   │
│                          │   └─────────────────────────────────────────────────┘   │
│                          │                                                         │
│                          │                                                         │
│                          │       ┌─────────────────────────────────────────────┐   │
│                          │       │ Ask Hermes anything...                      │   │
│                          │       │                                             │   │
│                          │       │ ＋    Hermes ▾                          ■    │   │
│  ⚙ Settings             │       └─────────────────────────────────────────────┘   │
├──────────────────────────┴──────────────────────────────────────────────────────────┤
│ ● Connected      Hermes active      1 task running                                 │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

The conversation occupies the majority of the available space. The agent's activity appears directly within the conversation rather than in a disconnected monitoring panel.

There is no permanent file explorer, project registration form, attachment management sidebar or execution dashboard.

## 2. Layout architecture

| Region | Purpose | Default dimensions |
|---|---|---:|
| A. Application header | Shared Hermesha navigation | 40 px high |
| B. Conversation sidebar | Conversation history and navigation | 260 px wide |
| C. Conversation header | Assistant selection and conversation actions | 48 px high |
| D. Conversation timeline | Messages and chronological agent activity | Flexible |
| E. Message composer | User input and attachments | 100–240 px high |
| F. Status bar | Concise connection and agent status | 24 px high |

```text
┌───────────────────────────────────────────────────────────┐
│                           A                               │
├──────────────────┬────────────────────────────────────────┤
│                  │                   C                    │
│                  ├────────────────────────────────────────┤
│                  │                                        │
│                  │                                        │
│        B         │                   D                    │
│                  │                                        │
│                  │                                        │
│                  ├────────────────────────────────────────┤
│                  │                   E                    │
├──────────────────┴────────────────────────────────────────┤
│                           F                               │
└───────────────────────────────────────────────────────────┘
```

The conversation timeline and conversation sidebar scroll independently. The application shell, conversation header and message composer remain stationary.

The conversation content should have a maximum reading width of approximately **800–860 px**, centered within the available workspace. This prevents messages from stretching across the entire monitor.

## 3. Visual design system

Use a neutral dark theme closely resembling the ChatGPT experience, while maintaining consistency with the proposed Projects workspace.

| Design token | Colour | Application |
|---|---|---|
| Application background | `#212121` | Main conversation |
| Sidebar background | `#171717` | Conversation history |
| Header background | `#212121` | Conversation header |
| User message background | `#303030` | User bubbles |
| Assistant message background | `transparent` | Assistant message region |
| Composer background | `#303030` | Message input |
| Reasoning background | `#262626` | Reasoning bubbles |
| Tool activity background | `#262626` | Tool-call bubbles |
| Primary text | `#ECECEC` | Messages |
| Secondary text | `#B4B4B4` | Supporting information |
| Muted text | `#858585` | Metadata |
| Subtle separator | `#363636` | Structural divisions |
| Hover background | `#2F2F2F` | Interactive elements |
| Active conversation | `#2C2C2C` | Selected history item |
| Hermesha accent | `#65C4B5` | Selective active states |
| Completed | `#73C991` | Successful execution |
| Running | `#D7BA7D` | Active execution |
| Failed | `#F48771` | Errors |

### Typography and spacing

| Component | Specification |
|---|---|
| Interface typography | Inter or system sans-serif |
| Conversation text | 16 px |
| Conversation line height | 25–27 px |
| Sidebar text | 14 px |
| Activity bubble text | 13–14 px |
| Composer text | 16 px |
| Code font | JetBrains Mono or Consolas |
| Code text | 13–14 px |
| Message group spacing | 24–32 px |
| Related activity spacing | 8–12 px |
| User bubble radius | 18–22 px |
| Tool bubble radius | 8–10 px |
| Composer radius | 24 px |

Unlike the Projects workspace, the Chat interface should use softer message shapes and more comfortable reading spacing.

Both interfaces belong to Hermesha, but their different functions justify different component styles.

---

# UI Components

## 4. Conversation sidebar

The sidebar should follow ChatGPT's conversation history model.

```text
┌─────────────────────────────┐
│ HERMESHA                 ◫  │
│                             │
│ ＋ New chat                 │
│ ⚲ Search chats             │
│                             │
│ Today                       │
│                             │
│   Logging configuration ··· │
│   Research notes            │
│   General discussion        │
│                             │
│ Yesterday                   │
│                             │
│   System architecture       │
│   Document review           │
│   Personal planning         │
│                             │
│ Previous 7 days             │
│                             │
│   Workspace analysis        │
│   Application design        │
│                             │
│                             │
│ ⚙ Settings                 │
└─────────────────────────────┘
```

### Sidebar behavior

The sidebar must support creating, opening, searching, renaming, archiving and deleting conversations, subject to the existing conversation-management capabilities.

Conversation actions should appear through a contextual overflow menu rather than permanently visible buttons.

```text
┌───────────────────────┐
│ Rename                │
│ Pin conversation      │
│ Archive               │
│ Delete                │
└───────────────────────┘
```

Conversations with active Hermes execution may display a small running indicator.

Opening another conversation must not interrupt an existing task.

Collapsing the sidebar should expand the conversation workspace without resetting the conversation or changing its scroll position unnecessarily.

## 5. New conversation state

When no conversation is active, the interface should display a clean ChatGPT-style start screen.

```text
┌────────────────────────────────────────────────────────────────────┐
│ Hermes ▾                                                      ··· │
│                                                                    │
│                                                                    │
│                                                                    │
│                            ◇                                       │
│                                                                    │
│                  What can I help you with?                         │
│                                                                    │
│          ┌──────────────────────────────────────────────┐          │
│          │ Ask Hermes anything...                       │          │
│          │                                              │          │
│          │ ＋     Hermes ▾                          ↑    │          │
│          └──────────────────────────────────────────────┘          │
│                                                                    │
│                                                                    │
└────────────────────────────────────────────────────────────────────┘
```

The user should be able to begin interacting immediately.

Do not require selecting a project, assigning an agent role, configuring execution modes or registering a directory before starting a conversation.

Hermes is a general-purpose assistant, not a coding-only assistant.

## 6. Message composer

The composer is the primary interaction control within Chat.

### Default state

```text
┌──────────────────────────────────────────────────────────────────┐
│ Ask Hermes anything...                                           │
│                                                                  │
│ ＋       Hermes ▾                                            ↑   │
└──────────────────────────────────────────────────────────────────┘
```

### With attachments

```text
┌──────────────────────────────────────────────────────────────────┐
│ ┌─────────────────────┐  ┌───────────────────────┐               │
│ │ 📁 hermes-life    × │  │ 📄 requirements.md  × │               │
│ │ Hosted directory    │  │ Hosted file           │               │
│ └─────────────────────┘  └───────────────────────┘               │
│                                                                  │
│ Review the attached project against the requirements.             │
│                                                                  │
│ ＋       Hermes ▾                                            ↑   │
└──────────────────────────────────────────────────────────────────┘
```

### During execution

```text
┌──────────────────────────────────────────────────────────────────┐
│ Ask Hermes anything...                                           │
│                                                                  │
│ ＋       Hermes ▾                                            ■   │
└──────────────────────────────────────────────────────────────────┘
```

The Send button changes into a Stop button while the current response or execution is active.

### Composer behavior

| Interaction | Expected behavior |
|---|---|
| Enter | Submit message |
| Shift + Enter | Insert new line |
| Paste image | Add image attachment |
| Drag file into composer | Add uploaded attachment |
| Attachment removal | Remove from unsent message |
| Typing long messages | Automatically expand composer |
| Maximum composer height reached | Scroll internally |
| Switch conversation | Preserve unsent draft |
| Switch to Projects | Preserve draft and attachments |
| Active execution | Present Stop control |
| Empty message | Disable Send unless attachment-only submission is supported |

Whether subsequent messages can be queued during execution must follow the actual Hermes conversation and execution model.

The composer must not silently submit concurrent requests that the backend cannot manage correctly.These features should be explicitly retained as **first-class components of the redesigned Chat interface**. They are valuable functional capabilities that distinguish Hermesha from a standard ChatGPT interface.

The goal is to preserve ChatGPT's clean conversational experience while retaining Hermesha's additional control over model selection, context consumption, token usage and execution costs.

Looking at the screenshots, I would preserve the functionality but change its presentation. Currently, selecting a model with a longer name causes the Send button to wrap onto another line, and the model selector occupies nearly the entire composer width. The controls need a more stable layout.

# 1. Revised message composer

### Default state

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                                                                          │
│ Ask Hermes anything...                                                   │
│                                                                          │
│ +     Tools ▾     GLM 5.3 Flash ▾                              Mic   ↑  │
└──────────────────────────────────────────────────────────────────────────┘
  ◔ Context 5%    47,800 / 1,048,576 tokens    Chat $0.01    Balance $12.09
```

### With attachments

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ ┌─────────────────────┐  ┌────────────────────────┐                     │
│ │ 📁 hermes-life    × │  │ 📄 requirements.md   × │                     │
│ └─────────────────────┘  └────────────────────────┘                     │
│                                                                          │
│ Review the attached project against the requirements.                     │
│                                                                          │
│ +     Tools ▾     GLM 5.3 Flash ▾                              Mic   ↑  │
└──────────────────────────────────────────────────────────────────────────┘
  ◔ Context 5%    47,800 / 1,048,576 tokens    Chat $0.01    Balance $12.09
```

### During active execution

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                                                                          │
│ Ask Hermes anything...                                                   │
│                                                                          │
│ +     Tools ▾     GLM 5.3 Flash ▾                              Mic   ■  │
└──────────────────────────────────────────────────────────────────────────┘
  ◔ Context 12%   122,637 / 1,048,576 tokens   Chat $0.09    Balance $12.01
```

The usage and cost information remains permanently visible but sits in a dedicated, compact telemetry strip beneath the composer.

This prevents longer model names, token counts or monetary values from interfering with the Send and Stop controls.

# 2. Component placement

| Component | Placement | Visibility |
|---|---|---|
| Attachment selector | Composer, bottom left | Always visible |
| Tools selector | Composer toolbar | Always visible |
| Model selector | Composer toolbar | Always visible |
| Microphone | Composer, bottom right | Always visible |
| Send / Stop | Composer, far right | Always visible |
| Context percentage | Telemetry strip | Always visible |
| Token counter | Telemetry strip | Always visible |
| Live chat cost | Telemetry strip | Always visible |
| Provider balance | Telemetry strip | Always visible |
| Detailed usage breakdown | Contextual popover | On demand |
| Project attachments | Above message input | When attached |
| Model pricing table | Model selection popover | On demand |

The telemetry strip should remain fixed relative to the composer and should not scroll away with the conversation.

# 3. Model selector redesign

Your existing model selector already contains useful information that should not be lost during the redesign:

- Model search.
- Worker default.
- Provider grouping.
- Model names.
- Context window sizes.
- Input pricing.
- Output pricing.
- Cache pricing.

Rather than replacing it with a simplified ChatGPT-style model dropdown, retain the detailed selector in a better-organized popover.

### Model selector wireframe

```text
       ┌───────────────────────────────────────────────────────────────────────┐
       │ Select model                                                      ×  │
       │                                                                       │
       │ [ Search models...                                                 ] │
       │                                                                       │
       │ WORKER DEFAULT                                                        │
       │ ✓ GLM 5.3 Flash                                                       │
       │                                                                       │
       │ OPENROUTER                                                            │
       │                                                                       │
       │ Model                       Context     Input/M   Output/M   Cache/M  │
       │ ───────────────────────────────────────────────────────────────────── │
       │ ✓ GLM 5.3 Flash              1.05M       $0.15      $0.50       —      │
       │   DeepSeek V3.2              163.8K      $0.26      $0.38       —      │
       │   Gemini 2.5 Flash           1.05M          —          —       —      │
       │   Claude Sonnet 4.5          1.00M       $3.00     $15.00       —      │
       │   Aion 3.5                   262.1K      $3.00      $6.00       —      │
       │   Aion 3.5 Mini              262.1K      $0.70      $1.40       —      │
       │   Aion-2.0                   131.1K      $0.80      $1.60       —      │
       │                                                                       │
       │                          Scroll for more models                       │
       └───────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────────┐
│ Ask Hermes anything...                                                   │
│                                                                          │
│ +     Tools ▾     GLM 5.3 Flash ▴                              Mic   ↑  │
└──────────────────────────────────────────────────────────────────────────┘
```

The model names and pricing above are taken from the supplied screenshot as illustrative UI data, not verified current pricing.

### Model selector dimensions

| Property | Specification |
|---|---|
| Default width | 700 px |
| Maximum width | Available conversation viewport |
| Maximum height | 480 px |
| Model row height | 32–36 px |
| Search input height | 36 px |
| Font size | 13 px |
| Position | Anchored above model selector |
| Scrolling | Internal |
| Column headings | Sticky |
| Selected model | Checkmark and subtle highlight |

### Model selector behavior

The selector should support searching, keyboard navigation, provider grouping and selection highlighting. Changing the model should update the applicable context limit and pricing information without clearing the conversation or composer.

Long model names should be truncated within the toolbar, with the full name available on hover.

For example:

```text
NVIDIA: Nemotron 3.5 Lightning (free)
```

Becomes:

```text
Nemotron 3.5 Lightning ▾
```

The full provider and model identifier remain available in the selector and tooltip.

# 4. Context window indicator

The context indicator should provide both an immediate visual representation and a detailed numerical value.

```text
◔ Context 12%    122,637 / 1,048,576 tokens
```

An alternative presentation uses a small progress ring or bar:

```text
Context 12%  ▰▱▱▱▱▱▱▱▱▱   122.6K / 1.05M
```

### Context usage states

| Usage | Visual state |
|---|---|
| 0–69% | Neutral |
| 70–84% | Amber |
| 85–94% | Orange |
| 95–100% | Red |

These thresholds are proposed UI defaults.

### Context details popover

Selecting the context indicator could reveal a more detailed breakdown where supported by the backend.

```text
┌─────────────────────────────────────────────┐
│ Context window                              │
│                                             │
│ Usage                                  12%  │
│ ▰▱▱▱▱▱▱▱▱▱                                 │
│                                             │
│ Used tokens                         122,637 │
│ Context limit                     1,048,576 │
│ Remaining                           925,939 │
│                                             │
│ Model                                       │
│ NVIDIA Nemotron 3.5 Lightning               │
│                                             │
│ ▸ Detailed context breakdown                │
└─────────────────────────────────────────────┘
```

Where actual context composition data is available, the expanded breakdown could distinguish conversation history, system instructions, attachments, tool results and other injected context.

Do not fabricate a breakdown if the backend only provides aggregate token counts.

# 5. Live token counter

The existing token counter must be preserved and connected to actual usage data.

It is important to distinguish between two different measurements:

| Measurement | Meaning |
|---|---|
| Context tokens | Tokens currently occupying the model's context window |
| Cumulative usage tokens | Total tokens consumed across API requests within the conversation |

A conversation may consume millions of cumulative tokens while only occupying a fraction of the current context window.

Context compaction may reduce the current context usage, but it does not reverse previously incurred costs.

The primary telemetry strip should display current context usage. Detailed cumulative token usage should remain accessible through an expanded usage panel.

# 6. Live conversation cost

The conversation cost should remain continuously visible.

```text
Chat $0.09
```

Selecting it opens a detailed breakdown.

```text
┌─────────────────────────────────────────────┐
│ Conversation usage                          │
│                                             │
│ Current conversation                 $0.09  │
│                                             │
│ Input tokens                              — │
│ Output tokens                             — │
│ Cached tokens                             — │
│ Delegated agent costs                     — │
│ Additional tool costs                     — │
│                                             │
│ Current response                          — │
│ Previous responses                        — │
│                                             │
│ View usage details                          │
└─────────────────────────────────────────────┘
```

The dashes represent data that must come from the actual backend.

### Cost tracking behavior

The chat cost should:

- Accumulate usage across the conversation.
- Include associated agent executions when their costs are available.
- Update during execution when live billing information is available.
- Reconcile with actual provider-reported usage after each request.
- Preserve historical costs when reopening conversations.
- Account for model changes during the conversation.
- Include incurred costs from stopped, failed or rerun requests where applicable.
- Distinguish estimated costs from confirmed billed costs.

Rerunning or editing a message must not erase the costs incurred by the previous execution.

# 7. Live provider balance

The provider balance should remain separate from the conversation cost.

```text
Chat $0.09     Balance $12.09
```

### Balance details

```text
┌─────────────────────────────────────────────┐
│ Provider balance                            │
│                                             │
│ Provider                         OpenRouter │
│ Available balance                    $12.09 │
│                                             │
│ Last updated                      Just now  │
│                                             │
│ Refresh balance                             │
└─────────────────────────────────────────────┘
```

The balance should be retrieved from the applicable provider or existing Hermes billing infrastructure.

It should not simply be calculated by subtracting the conversation cost from a previously recorded balance, because other conversations, agents or external applications may be consuming the same provider credits.

If the balance is temporarily unavailable, display its last confirmed value with an appropriate stale-state indicator.

# 8. Live telemetry data flow

```text
                 User submits message
                          │
                          ▼
                  Hermes execution
                          │
              ┌───────────┼───────────┐
              ▼           ▼           ▼
         Model usage   Agent usage   Tool usage
              │           │           │
              └───────────┼───────────┘
                          ▼
                  Usage aggregation
                          │
          ┌───────────────┼────────────────┐
          ▼               ▼                ▼
    Context usage    Chat total cost   Provider balance
          │               │                │
          └───────────────┼────────────────┘
                          ▼
                 Composer telemetry
```

The balance itself should be sourced from the provider's account information, with usage events triggering a refresh where appropriate.

All telemetry must be driven by actual backend data rather than simulated frontend counters.

# 9. Revised complete Chat wireframe

```text
┌─────────────────────────────────────────────────────────────────────────────────┐
│ HERMESHA       Chat    Projects                              Search    Account  │
├──────────────────────┬──────────────────────────────────────────────────────────┤
│                      │ Hermes                                              ··· │
│ ＋ New chat          │                                                          │
│ ⚲ Search chats      │                                                          │
│                      │                  ┌─────────────────────────────────────┐ │
│ Today                │                  │ Review the logging configuration.  │ │
│                      │                  │ 📁 hermes-life                      │ │
│ Logging configuration│                  └─────────────────────────────────────┘ │
│ Research notes       │                                                          │
│ General discussion   │   ◇ Hermes                                               │
│                      │                                                          │
│ Yesterday            │   I'll inspect the existing configuration.               │
│                      │                                                          │
│ System architecture  │   ▸ Reasoning summary                              3s    │
│ Document review      │   ▸ Inspect workspace                     Completed ✓    │
│                      │   ▸ Read configuration                    Completed ✓    │
│ Previous 7 days      │                                                          │
│                      │   The current configuration requires two changes.       │
│ Application design   │                                                          │
│ Workspace analysis   │   ▾ Development agent                         Running   │
│                      │     Updating configuration files...                     │
│                      │                                                          │
│                      │                                                          │
│                      │   ┌────────────────────────────────────────────────────┐ │
│                      │   │ Ask Hermes anything...                            │ │
│                      │   │                                                    │ │
│                      │   │ +   Tools ▾   GLM 5.3 Flash ▾             Mic   ■ │ │
│                      │   └────────────────────────────────────────────────────┘ │
│                      │    ◔ 12%   122,637 / 1,048,576   Chat $0.09   Bal $12.09 │
│ ⚙ Settings          │                                                          │
└──────────────────────┴──────────────────────────────────────────────────────────┘
```

# 10. Addendum to the Chat development specification

Add the following to the previous specification so the coding agent does not remove these capabilities while simplifying the interface.

## Model Selection and Live Usage Telemetry

The Chat redesign must preserve the existing model selection, context monitoring, token accounting, conversation cost tracking and provider balance functionality.

These are mandatory functional components of the Chat workspace and must not be removed, simplified into nonfunctional indicators or hidden entirely within settings during the visual redesign.

### Model Selection

Retain the model selector within the message composer toolbar.

Preserve the existing model catalogue and associated metadata, including provider grouping, model search, worker defaults, context window capacity, input pricing, output pricing and cache pricing.

Redesign the selector as a searchable, scrollable popover anchored above the composer.

The selector should use consistent typography, aligned pricing columns, clear selection states and restrained visual styling.

Long model names must not cause the composer toolbar to wrap or displace the Send, Stop or microphone controls.

Preserve the underlying model identifiers and existing model selection semantics.

Changing models must not reset the conversation, remove attachments or discard unsent messages.

The displayed context capacity and applicable pricing must reflect the selected model and actual execution configuration.

### Persistent Telemetry Strip

Introduce a dedicated compact telemetry strip immediately beneath the message composer.

The following information must remain continuously visible:

- Current context window utilization percentage.
- Current context token count.
- Selected model's maximum context capacity.
- Cumulative cost of the active conversation.
- Available balance for the applicable provider.

The telemetry strip must remain stationary relative to the composer and update independently of conversation scrolling.

Use flat, compact text indicators rather than individually bordered badges.

Do not remove these indicators in pursuit of a minimal ChatGPT-style appearance.

### Context Monitoring

Display current context utilization as both a percentage and a numerical token count.

The utilization percentage must use the actual effective context capacity associated with the selected model and execution configuration.

Provide a contextual breakdown of context composition where supported by the backend.

Distinguish current context occupancy from cumulative API token consumption.

Context compaction or truncation may reduce current context occupancy but must not reduce historical usage accounting.

### Token Accounting

Preserve actual token usage reporting throughout the conversation lifecycle.

Where available, track input tokens, output tokens, cached tokens and other provider-reported usage categories.

Distinguish current-context tokens from cumulative conversation usage.

Update live values during execution where supported and reconcile them with authoritative usage reports after execution.

Do not substitute arbitrary token estimates for actual reported values without clearly identifying them as estimates.

### Live Conversation Cost

Display the accumulated monetary cost of the active conversation.

Include model usage and associated delegated agent execution costs where supported by the existing accounting infrastructure.

Costs must accumulate across model changes, subsequent messages, reruns, edited-message branches and interrupted executions where charges have actually been incurred.

Editing or regenerating a response must not erase previously incurred costs.

Provide an expandable usage breakdown showing available per-response, per-model and per-agent cost information.

Prevent duplicate accounting when usage events are replayed or received more than once.

Distinguish estimated live costs from confirmed provider-reported charges.

### Live Provider Balance

Display the available balance associated with the applicable provider or billing account.

Retrieve the balance through the existing provider integration or billing infrastructure.

Refresh the balance during or after execution according to the provider's supported capabilities.

Do not assume the active conversation is the only consumer of the provider balance.

When a live balance cannot be retrieved, retain the last confirmed value and clearly indicate its freshness or unavailable state.

### Composer Layout Stability

Separate the composer into three visual regions:

1. Attachment and message-input area.
2. Interaction toolbar containing attachments, tools, model selection, microphone and Send or Stop.
3. Persistent usage and billing telemetry strip.

The Send and Stop controls must remain anchored to the bottom-right of the composer toolbar.

Long model names and changing telemetry values must not cause these controls to wrap onto another line.

On narrower displays, use model-name truncation and responsive telemetry presentation without making important usage and billing information inaccessible.

### Backend Integration

Inspect and preserve the existing model catalogue, model routing, usage accounting, context monitoring and provider balance integrations.

Do not introduce a separate billing or usage-accounting system if an authoritative implementation already exists.

Connect all telemetry components to actual execution and provider data.

The redesigned interface must preserve existing functionality while improving its readability, organization and visual consistency.

### Acceptance Criteria

The implementation is complete only when:

- The model selector retains the existing model catalogue and pricing information.
- Model searching and switching remain functional.
- Context capacity updates correctly when changing models.
- Context utilization and token counts reflect actual execution data.
- Conversation costs update during execution where supported.
- Historical incurred costs remain intact after editing, rerunning or stopping responses.
- Provider balance reflects actual provider information.
- Reopening conversations restores their associated usage and cost history.
- Switching between Chat and Projects does not reset accounting or execution state.
- Long model names do not disrupt composer layout.
- Send and Stop remain consistently positioned.
- All existing model selection and accounting capabilities survive the visual redesign.

The ChatGPT-style visual reference governs presentation and interaction quality. It must not be interpreted as a requirement to remove Hermesha-specific capabilities that provide meaningful control over agent execution, context consumption and financial usage.

## 11. Final design direction

The Chat interface should combine three complementary elements:

| Design influence | Purpose |
|---|---|
| ChatGPT | Conversation layout, composer, message interactions |
| Hermes | Agent execution, tools, delegation, workflow visibility |
| Hermesha | Model selection, hosted attachments, context monitoring, token accounting and live costs |

The proposed layout separates telemetry from the interaction toolbar, but preserves all the information visible in your screenshots. The availability and accuracy of live billing updates will depend on the existing backend and provider integrations, which have not been inspected here.

**The intention is to simplify the presentation, not simplify the capabilities.**

## 7. Attachment menu

Selecting the attachment icon opens a contextual menu.

```text
┌───────────────────────────────┐
│ Upload files                  │
│ Upload images                 │
├───────────────────────────────┤
│ Browse hosted computer...     │
│ Attach hosted directory...    │
│ Attach project workspace...   │
├───────────────────────────────┤
│ Recent attachments          › │
└───────────────────────────────┘
```

The attachment system must support both files uploaded from the user's current device and references to existing resources on the hosted computer.

### Hosted filesystem browser

```text
┌────────────────────────────────────────────────────────────────┐
│ Attach hosted files                                          × │
├────────────────────────────────────────────────────────────────┤
│ Location: /home/user/Apps/                                     │
│                                                                │
│ Places                 Files and directories                   │
│                                                                │
│ Home                   □ 📁 hermes-life                        │
│ Desktop                □ 📁 media-viewer                       │
│ Documents              □ 📁 slasher                            │
│ Downloads              □ 📁 video-dedupe                       │
│ Apps                   □ 📁 hl-demo-worker                     │
│ Projects               □ 📁 janas-test                         │
│                                                                │
│ Selected: 2 directories                                        │
│                                                                │
│                                    [ Cancel ] [ Attach ]       │
└────────────────────────────────────────────────────────────────┘
```

The browser must reflect the actual permitted hosted filesystem. Project registration must not be required merely to attach an existing file or directory.

The paths and example entries above are illustrative.

### Attachment modes

Preserve the existing Hermesha attachment modes, but present them through an attachment's contextual settings.

```text
┌────────────────────────────────────┐
│ hermes-life                        │
├────────────────────────────────────┤
│ Attachment mode                    │
│                                    │
│ ◉ Access                           │
│ ○ Manifest                         │
│ ○ Inline                           │
│                                    │
│ Open in Projects                   │
│ View details                       │
│ Remove attachment                  │
└────────────────────────────────────┘
```

The existing backend definitions of Access, Manifest and Inline should be preserved rather than reimplemented based on assumptions about their names.

Attaching a directory should not automatically inject every file into the conversation context when the existing access mechanism supports on-demand retrieval.

---

# Conversation Rendering and Workflow

## 8. Conversation as the central workspace

This is the most important behavioral requirement.

All user-visible messages, available reasoning summaries, tool calls, agent delegation, execution progress and final responses should form a single chronological conversation timeline.

The conversation should not consist of a user message followed by an isolated final answer while the actual work happens invisibly elsewhere.

The user should be able to understand what Hermes is doing as the work progresses.

```text
User message
    │
    ▼
Assistant introduction
    │
    ▼
Available reasoning summary
    │
    ▼
Tool execution
    │
    ▼
Tool result
    │
    ▼
Assistant progress update
    │
    ▼
Delegated agent execution
    │
    ▼
Additional tool execution
    │
    ▼
Verification
    │
    ▼
Final assistant response
```

This sequence is illustrative, not mandatory.

The interface must render the actual events emitted by Hermes. It must not manufacture artificial reasoning stages, tool calls or progress messages to fit a predetermined workflow.

## 9. User message bubbles

User messages should be right-aligned within the centered conversation column.

```text
                     ┌─────────────────────────────────────┐
                     │ Review the attached configuration   │
                     │ and identify why logging is failing.│
                     │                                     │
                     │ 📁 hermes-life                       │
                     └─────────────────────────────────────┘
                                               Copy   Edit
```

User messages should support text, attachments, Markdown where applicable, copying, editing and branch navigation.

Message actions should appear on hover, keyboard focus or explicit interaction, rather than as permanently bordered buttons.

## 10. Assistant message bubbles

Assistant messages should be left-aligned and visually distinct from user messages.

Following ChatGPT's design, assistant bubbles can use a transparent background and rely on alignment, typography and spacing rather than enclosing every response in a coloured card.

```text
◇ Hermes

I identified the issue in the logging configuration.

The application initializes its logger before loading the
environment-specific configuration. As a result, the default
logging format remains active.

### Changes made

Updated the initialization order and added a regression test.

┌──────────────────────────────────────────────────┐
│ config/logging.py                       Open  ↗  │
│ Modified                                         │
└──────────────────────────────────────────────────┘

Copy     Rerun     ···
```

Assistant messages must support Markdown, headings, tables, syntax-highlighted code, images, documents, links, generated artifacts and references to hosted files.

Code blocks should have appropriate language labels and copy actions.

File references should offer an Open in Projects action when the referenced file is accessible through the Projects workspace.

## 11. Reasoning summary bubbles

Available reasoning summaries should appear as distinct, collapsible conversation elements.

### Collapsed state

```text
┌───────────────────────────────────────────────────────────┐
│ ▸ Reasoning summary                                  4s  │
└───────────────────────────────────────────────────────────┘
```

### Expanded state

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Reasoning summary                                  4s  │
├───────────────────────────────────────────────────────────┤
│ The configuration needs to be inspected before changes    │
│ are made. The logging initialization and environment       │
│ settings are the relevant areas to examine.               │
└───────────────────────────────────────────────────────────┘
```

### Streaming state

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Reasoning summary                         In progress  │
│                                                           │
│ Examining the available configuration...                  │
└───────────────────────────────────────────────────────────┘
```

Render reasoning summaries only when the configured model or existing Hermes infrastructure actually makes them available.

Do not invent summaries, simulate hidden reasoning or expose private chain-of-thought data.

Completed reasoning bubbles should be compact and collapsible. Their content must remain available when reopening the conversation.

## 12. Tool-call bubbles

Every user-visible tool execution should appear in chronological order within the conversation.

### Running tool

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Read file                                      Running  │
│                                                           │
│ File: config/logging.py                                   │
│ Reading hosted file contents...                           │
└───────────────────────────────────────────────────────────┘
```

### Completed tool

```text
┌───────────────────────────────────────────────────────────┐
│ ▸ Read file                                 Completed ✓  │
└───────────────────────────────────────────────────────────┘
```

### Failed tool

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Read file                                    Failed ×  │
│                                                           │
│ The requested file could not be found.                    │
│ config/old_logging.py                                     │
│                                                           │
│ Error details                                             │
└───────────────────────────────────────────────────────────┘
```

### Expanded completed tool

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Search project files                       Completed ✓  │
├───────────────────────────────────────────────────────────┤
│ Input                                                     │
│ Search: logging                                           │
│ Directory: hermes-life                                    │
│                                                           │
│ Result                                                    │
│ Found 4 matching files.                                   │
│                                                           │
│ config/logging.py                                         │
│ hermes_life/logger.py                                     │
│ tests/test_logging.py                                     │
│ README.md                                                │
│                                                           │
│ Duration: 0.8 seconds                                     │
└───────────────────────────────────────────────────────────┘
```

### Tool execution states

| State | Visual behavior |
|---|---|
| Queued | Muted pending indicator |
| Running | Subtle animated execution indicator |
| Awaiting approval | Clearly labelled approval state |
| Completed | Compact success indicator |
| Failed | Error indicator and available details |
| Cancel requested | Indicate cancellation is pending |
| Cancelled | Clearly distinguish from failure |
| Interrupted | Preserve partial output |
| Unknown/disconnected | Indicate that execution status is unconfirmed |

Tool bubbles must be driven by actual execution events.

A tool must not be marked completed merely because the assistant finished streaming text.

Tool inputs and outputs should be displayed where available and appropriate, with sensitive credentials and internal secrets excluded.

## 13. Delegated agent activity

Hermes' existing agent orchestration should also be represented within the conversation.

Agent activity should not require the user to navigate to Work, Activity or another monitoring view to understand what is happening.

```text
┌───────────────────────────────────────────────────────────┐
│ ▾ Development agent                             Running  │
├───────────────────────────────────────────────────────────┤
│ Task: Update logging configuration                        │
│                                                           │
│ ✓ Inspect project structure                               │
│ ✓ Read existing logging configuration                     │
│ ● Apply requested modifications                           │
│ ○ Run verification                                        │
│                                                           │
│ View task details                                         │
└───────────────────────────────────────────────────────────┘
```

The actual agent role, task identity, execution status and available progress information must come from the existing Hermes infrastructure.

Do not introduce a separate agent orchestration system for the Chat interface.

Multiple agents may execute concurrently. Their activities should be associated with the correct originating conversation and request.

Parallel tasks should be visually identifiable without destroying the chronological ordering of the conversation.

## 14. Complete conversation workflow example

This is how a real task should appear to the user.

```text
                                      ┌─────────────────────────────┐
                                      │ Update the logging format   │
                                      │ to include timestamps.      │
                                      │                             │
                                      │ 📁 hermes-life               │
                                      └─────────────────────────────┘

◇ Hermes

I'll inspect the logging implementation and update the
configuration where necessary.

┌──────────────────────────────────────────────────────────────┐
│ ▸ Reasoning summary                                     3s  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│ ▸ Inspect workspace                           Completed ✓  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│ ▸ Read logging configuration                  Completed ✓  │
└──────────────────────────────────────────────────────────────┘

The current logging format does not include a timestamp.
I'm updating the configuration and its associated test.

┌──────────────────────────────────────────────────────────────┐
│ ▸ Development agent                           Completed ✓  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│ ▸ Modify logging.py                            Completed ✓  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│ ▸ Run regression tests                         Completed ✓  │
└──────────────────────────────────────────────────────────────┘

The logging configuration has been updated and the tests pass.

### Modified files

┌──────────────────────────────────────────────────────────────┐
│ config/logging.py                              Open in IDE ↗│
│ Modified                                                     │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│ tests/test_logging.py                         Open in IDE ↗ │
│ Modified                                                     │
└──────────────────────────────────────────────────────────────┘

The changes have been applied to the hosted workspace.

Copy     Rerun     ···
```

The important distinction is that **the workflow and the answer are part of the same conversation**.

Ordinary conversations that do not require tools or delegated work should remain simple and should not display unnecessary agent activity bubbles.

---

# Streaming and Execution Behavior

## 15. Real-time streaming

The Chat interface must support live rendering of both assistant content and agent execution events.

| Event | UI response |
|---|---|
| User message accepted | Add user bubble |
| Assistant response started | Create assistant message region |
| Text delta received | Append streamed text |
| Reasoning summary received | Create or update reasoning bubble |
| Tool started | Create running tool bubble |
| Tool output received | Update existing tool bubble |
| Tool completed | Change execution state |
| Agent delegated | Create agent activity element |
| Agent progress received | Update associated activity element |
| Approval required | Display approval interaction |
| File change applied | Update file reference and shared workspace state |
| Response completed | Finalize assistant message |
| Execution interrupted | Preserve partial response and activity |
| Execution failed | Display actual failure state |

### Streaming requirements

The interface must render content incrementally rather than waiting for the entire response.

Tool and agent bubbles must appear when their associated events occur, not be reconstructed exclusively after task completion.

Assistant text, reasoning summaries and tool events may interleave.

The frontend should preserve their actual ordering instead of forcing all tools to appear before or after a single final assistant message.

Repeated streaming events must update their existing elements rather than creating duplicate bubbles.

Markdown rendering should remain stable during streaming, including incomplete code blocks, tables and formatting.

## 16. Scrolling behavior

Smooth scrolling is essential to the conversational experience.

| User behavior | Expected result |
|---|---|
| User is near the bottom | Follow new messages and streamed content |
| User scrolls upward | Suspend automatic scrolling |
| New content arrives while reading history | Preserve current reading position |
| User selects scroll-to-bottom | Resume following live content |
| User expands a tool bubble | Maintain stable viewport position where practical |
| User reopens a conversation | Restore saved position where available |
| User submits a new message | Bring the new turn into view |

### New content indicator

```text
                   Conversation content above...

                         ↓ New activity

          ┌───────────────────────────────────────┐
          │ Ask Hermes anything...               │
          └───────────────────────────────────────┘
```

Do not force the user to the bottom on every streamed token, tool event or agent progress update.

---

# Interactive Conversation Controls

## 17. Stop

The Stop control must interrupt actual execution, not merely stop displaying streamed text.

### Expected workflow

```text
User selects Stop
        │
        ▼
Cancellation request sent to Hermes
        │
        ▼
Relevant execution scope receives cancellation
        │
        ▼
Backend reports cancellation outcome
        │
        ▼
Conversation updates with actual execution state
```

### Interrupted conversation

```text
◇ Hermes

I have inspected the configuration and identified the
following issues...

┌───────────────────────────────────────────────┐
│ ▸ Inspect configuration          Completed ✓ │
└───────────────────────────────────────────────┘

┌───────────────────────────────────────────────┐
│ ▸ Development agent                Cancelled │
└───────────────────────────────────────────────┘

Response stopped.

Copy     Rerun
```

Stopping must preserve received content and completed tool results.

Where cancellation is supported, it should propagate to the relevant active agent tasks and tool executions associated with the current request.

Where an operation cannot be interrupted immediately, show the actual state, such as **Stopping…** or **Cancellation pending**.

Stopping a request must not imply that previously completed filesystem modifications have been reversed.

The Stop button should target the current conversation execution rather than indiscriminately stopping unrelated Hermes tasks.

## 18. Edit submitted message

Previously submitted user messages should expose an Edit action.

### Editing state

```text
                  ┌──────────────────────────────────────────┐
                  │ Review the logging configuration and     │
                  │ add timestamps to all log messages.      │
                  │                                          │
                  │ 📁 hermes-life                            │
                  │                                          │
                  │                    Cancel      Send      │
                  └──────────────────────────────────────────┘
```

Editing should occur directly within the existing message position.

The user should be able to modify text and, where supported, update attachments.

Selecting Cancel restores the original message without changing conversation history.

Selecting Send submits the revised message using the conversation context that preceded the original message.

## 19. Rerun assistant response

Completed, failed or interrupted assistant responses should provide a Rerun action.

```text
◇ Hermes

The configuration uses the default logging format.

Copy     Rerun     ···
```

Selecting Rerun should generate a new assistant response to the same preceding user message.

The user must not need to copy and manually resubmit the original message.

A rerun should preserve the original response as an alternative branch rather than destructively overwriting it.

```text
◇ Hermes

Alternative response content...

              ‹  2 / 3  ›

Copy     Rerun     ···
```

Each response variant should retain its own associated reasoning summaries, tool calls, agent activity and execution results.

The user should be able to navigate between available response variants.

## 20. Edit and rerun conversation

Editing an earlier user message changes the conversation from that point onward.

The system must use the preceding conversation context and the revised message, without accidentally including responses from the abandoned continuation.

### Conversation branching model

```text
Message 1
    │
Response 1
    │
Message 2
    │
Response 2
    │
Message 3 — Original
    │
Response 3 — Original
    │
Message 4
    │
Response 4
```

After editing Message 3:

```text
Message 1
    │
Response 1
    │
Message 2
    │
Response 2
    │
    ├── Message 3 — Original
    │       │
    │   Response 3 — Original
    │       │
    │   Message 4
    │       │
    │   Response 4
    │
    └── Message 3 — Edited
            │
        New Hermes execution
            │
        New Response 3
```

The active conversation should display the selected continuation.

Previous branches should remain accessible where supported by the conversation data model.

### Critical distinction for an agent system

Unlike a conventional chatbot, Hermes may perform real operations during a response.

Rerunning or editing a message must not silently assume that the hosted filesystem, external services or agent execution environment have returned to their earlier state.

Conversation branching and filesystem rollback are separate operations.

A rerun may operate on files that have already been modified by a previous execution. The execution system must evaluate the current environment and preserve existing approval requirements for operations that may be repeated.

This is particularly important for file modifications, deletions, deployments, external messages and other operations with persistent effects.

---

# Integration with Projects

## 21. Shared filesystem workflow

Chat and Projects must remain visually independent while sharing the same underlying filesystem and execution infrastructure.

```text
┌──────────────────────┐
│     Chat Workspace   │
│                      │
│ User submits request │
│ Attaches resources   │
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│   Hermes Agent Core  │
│                      │
│ Reasoning summaries  │
│ Tool execution       │
│ Agent delegation     │
│ Task execution       │
└──────────┬───────────┘
           │
           ▼
┌──────────────────────┐
│ Execution Environment│
│                      │
│ Hosted filesystem or │
│ isolated work machine│
└──────────┬───────────┘
           │
    Review / Apply
     when required
           │
           ▼
┌──────────────────────┐
│  Hosted Filesystem   │
└──────────┬───────────┘
           │
     Shared events
           │
       ┌───┴────────────┐
       ▼                ▼
┌──────────────┐ ┌──────────────┐
│     Chat     │ │   Projects   │
│              │ │              │
│ Results      │ │ File tree    │
│ File links   │ │ Open editors │
│ Task summary │ │ Git changes  │
└──────────────┘ └──────────────┘
```

When Hermes modifies a file through Chat, the Project workspace should automatically reflect the modification once it has actually been applied to the hosted filesystem.

The Chat conversation should distinguish files that have been modified on the host from pending work-machine changes.

## 22. File result components

Generated and modified files should appear as contextual result components within the conversation.

```text
┌─────────────────────────────────────────────────────────────┐
│ 📄 logging.py                                               │
│ config/logging.py                                           │
│ Modified · Applied to host                                  │
│                                                             │
│ Open in Projects     View changes     Download               │
└─────────────────────────────────────────────────────────────┘
```

For pending modifications:

```text
┌─────────────────────────────────────────────────────────────┐
│ 📄 logging.py                                               │
│ config/logging.py                                           │
│ Modified · Pending review                                   │
│                                                             │
│ Review changes       Open in Projects                       │
└─────────────────────────────────────────────────────────────┘
```

Available actions must reflect the actual file state and existing synchronization capabilities.

Opening a file in Projects should switch to the appropriate workspace and editor tab without losing the originating conversation.

Returning to Chat should restore the conversation's previous state.

## 23. Approval and review interactions

Where the existing Hermes execution policy requires user approval, the request should appear directly in the conversation.

```text
┌─────────────────────────────────────────────────────────────┐
│ Approval required                                           │
│                                                             │
│ Hermes has prepared changes to 3 files.                     │
│ These changes have not been applied to the hosted system.  │
│                                                             │
│ config/logging.py                                           │
│ hermes_life/logger.py                                       │
│ tests/test_logging.py                                      │
│                                                             │
│ View changes                                                │
│                                                             │
│                          Reject       Approve               │
└─────────────────────────────────────────────────────────────┘
```

The approval component should be connected to the existing authorization and review mechanism.

It must not introduce a parallel approval system that bypasses established execution policies.

---

# Conversation State and Frontend Architecture

## 24. Conversation persistence

Reopening a conversation should restore the actual conversation structure, not merely its user and assistant text.

| Information | Persistence requirement |
|---|---|
| User messages | Permanent conversation history |
| Assistant messages | Permanent conversation history |
| Available reasoning summaries | Associated response history |
| Tool calls and results | Associated execution history |
| Delegated agent activity | Associated execution history |
| Execution states | Actual persisted or reconciled state |
| Attachments | Resource references and metadata |
| Generated files | Artifact or filesystem references |
| Response variants | Branch history |
| Edited messages | Message version history |
| Unsent drafts | Per-conversation UI state |
| Scroll position | Per-conversation UI state |
| Expanded activity bubbles | Preferably restored UI state |

Do not reconstruct historical activity using invented events.

Conversation history should preserve the relationship between messages and their corresponding Hermes executions.

## 25. Frontend component hierarchy

```text
HermeshaApplication
│
├── ApplicationHeader
├── GlobalNavigation
│
├── ChatWorkspace
│   │
│   ├── ConversationSidebar
│   │   ├── NewConversation
│   │   ├── ConversationSearch
│   │   ├── ConversationList
│   │   └── ConversationContextMenu
│   │
│   ├── ConversationWorkspace
│   │   │
│   │   ├── ConversationHeader
│   │   │   ├── AssistantSelector
│   │   │   └── ConversationActions
│   │   │
│   │   ├── ConversationTimeline
│   │   │   │
│   │   │   ├── UserMessage
│   │   │   │   ├── MessageContent
│   │   │   │   ├── MessageAttachments
│   │   │   │   ├── MessageActions
│   │   │   │   └── MessageEditor
│   │   │   │
│   │   │   ├── AssistantMessage
│   │   │   │   ├── MarkdownRenderer
│   │   │   │   ├── CodeBlock
│   │   │   │   ├── ArtifactReference
│   │   │   │   ├── FileReference
│   │   │   │   └── ResponseActions
│   │   │   │
│   │   │   ├── ReasoningSummaryBubble
│   │   │   ├── ToolCallBubble
│   │   │   ├── AgentActivityBubble
│   │   │   ├── ApprovalRequest
│   │   │   ├── ExecutionStateNotice
│   │   │   └── BranchNavigator
│   │   │
│   │   ├── ScrollToBottom
│   │   │
│   │   └── MessageComposer
│   │       ├── AttachmentList
│   │       ├── AttachmentMenu
│   │       ├── HostedFilePicker
│   │       ├── MessageInput
│   │       ├── SendButton
│   │       └── StopButton
│   │
│   └── ConversationStateController
│
├── ProjectsWorkspace
│
└── ApplicationStatusBar

Shared application services
│
├── Canonical conversation service
├── Hermes execution service
├── Agent event infrastructure
├── Filesystem service
├── Workspace synchronization
├── Attachment service
├── Permission and approval service
└── Persistence and state management
```

The component hierarchy is a proposed frontend structure, not a description of the current codebase.

The existing canonical conversation system should remain the authoritative source of conversation state.

## 26. Conversation event model

The frontend should normalize actual Hermes events into a chronological timeline.

The following is an illustrative event contract to guide integration.

| Event type | Associated UI |
|---|---|
| `message.created` | User or assistant message |
| `response.started` | Assistant response |
| `response.delta` | Streaming text |
| `reasoning.summary.delta` | Available reasoning summary |
| `tool.started` | Running tool bubble |
| `tool.output` | Tool output update |
| `tool.completed` | Completed tool state |
| `tool.failed` | Failed tool state |
| `agent.delegated` | Agent activity bubble |
| `agent.progress` | Agent progress update |
| `agent.completed` | Completed agent state |
| `approval.requested` | Approval component |
| `approval.resolved` | Approval outcome |
| `file.changed` | File reference update |
| `response.completed` | Finalized response |
| `execution.cancel.requested` | Stopping state |
| `execution.cancelled` | Cancelled state |
| `execution.failed` | Failure state |

These event names are proposed examples, not verified Hermes event names.

The coding agent must inspect and map the actual existing event infrastructure before creating new event contracts.

### Required event associations

Each relevant event should be associated with sufficient identifiers to determine its originating conversation, message, execution, tool call, agent task and response branch.

The frontend must support event ordering, deduplication, reconnection, partial responses and concurrent agent activity.

After reconnecting, the interface should reconcile with the backend's authoritative execution state rather than assume that tasks stopped when the connection was lost.

---

# Implementation and Acceptance Criteria

## 27. Implementation priorities

| Phase | Objective |
|---|---|
| 1 | Inspect existing conversation, execution and event infrastructure |
| 2 | Establish high-fidelity ChatGPT-style visual shell |
| 3 | Implement conversation history and message rendering |
| 4 | Integrate real-time assistant streaming |
| 5 | Integrate reasoning summaries, tool calls and agent activity |
| 6 | Implement Stop and execution-state handling |
| 7 | Implement Edit, Rerun and conversation branching |
| 8 | Integrate hosted filesystem attachments |
| 9 | Integrate Chat-to-Projects navigation and file updates |
| 10 | Validate persistence, reconnection and UI behavior |

Avoid replacing working Hermes infrastructure merely to accommodate a new frontend component structure.

## 28. Functional acceptance criteria

| Test scenario | Expected result |
|---|---|
| General conversation | Works without selecting a project |
| New conversation | Clean start screen and functional composer |
| Long assistant response | Streams incrementally |
| Tool execution | Appears within the conversation as it happens |
| Multiple sequential tools | Displayed in chronological order |
| Parallel agents | Correctly associated with the originating task |
| Tool failure | Actual error state is visible |
| Reasoning available | Displayed in a collapsible summary bubble |
| Reasoning unavailable | No fabricated reasoning bubble |
| Stop response | Actual cancellation request reaches Hermes |
| Edit message | Inline editing and correct preceding context |
| Rerun response | New response without manually resubmitting |
| Edit earlier message | Correct conversation branch |
| Reopen conversation | Messages and activity history restored |
| Scroll upward during streaming | Reading position preserved |
| Attach hosted file | No unnecessary project registration |
| Attach hosted directory | Existing access semantics preserved |
| Switch to Projects | Conversation and execution continue |
| Agent modifies file | Projects reflects applied changes |
| Connection interrupted | Status is reconciled upon reconnection |
| Approval required | Correct approval interaction appears |

## 29. Visual acceptance criteria

The Chat tab should closely resemble ChatGPT in its layout, message density, typography, composer placement and interaction patterns.

The next implementation should be validated using screenshots of these actual states:

- New conversation.
- Normal conversational exchange.
- Streaming assistant response.
- Active tool execution.
- Multiple collapsed and expanded activity bubbles.
- Delegated agent workflow.
- Failed execution.
- Interrupted response.
- Edited user message.
- Response branch selection.
- Message with hosted directory attachments.
- Completed task containing generated file references.

Functional testing alone is insufficient. The conversation must also remain visually readable during complex, multi-agent workflows.

---

# 30. Development specification for the coding agent

# Hermesha Chat Workspace Redesign

## Objective

Redesign the Chat workspace to provide a high-fidelity ChatGPT-style conversational experience, integrated with the existing Hermes general-purpose agent system.

The redesign must address visual architecture, message rendering, streaming behavior, tool calls, delegated agent activity, conversation state, execution controls and hosted filesystem integration.

Do not create a dashboard containing a chat component. The conversation itself must be the central workspace.

## Visual Architecture

Use ChatGPT as the primary visual and interaction reference.

Implement a full-height conversation workspace containing a collapsible conversation-history sidebar, compact conversation header, centered conversation timeline and persistent message composer.

Use neutral charcoal backgrounds, comfortable conversation typography, soft user message bubbles, subtle contextual controls and minimal decorative borders.

Remove unnecessary dashboard cards, preset action buttons, permanently visible configuration forms, project registration controls and redundant navigation elements.

Keep Chat visually and functionally independent from the VS Code-style Projects workspace.

## Conversation Rendering

Display user and assistant messages as distinct conversation elements.

Render available reasoning summaries, tool calls, tool results, delegated agent activity, execution progress and approval requests as separate collapsible elements directly within the conversation.

Maintain the actual chronological sequence of events.

Assistant messages should support streaming Markdown, syntax-highlighted code, tables, images, generated artifacts and hosted filesystem references.

Do not fabricate reasoning summaries or execution activity.

Only display reasoning summaries that are actually available from the configured model and Hermes infrastructure.

## Real-Time Execution

Connect the frontend to actual Hermes execution events.

Stream assistant content and agent activity incrementally.

Tool calls must appear when execution begins and update as their state changes.

Support queued, running, awaiting approval, completed, failed, interrupted and cancelled states.

Do not infer tool completion from assistant text completion.

Agent delegation and progress must be represented within the originating conversation.

Use the existing agent orchestration infrastructure rather than introducing a separate execution system.

## Interactive Controls

Implement Stop, Edit, Rerun and Edit-and-Rerun functionality.

Stop must request cancellation of the relevant active execution and associated tasks where cancellation is supported.

Preserve partial responses and completed tool results.

Edit must allow modification of previously submitted user messages directly within the conversation.

Rerun must regenerate an assistant response using the relevant preceding context without requiring the user to manually resubmit the original message.

Editing an earlier message must create a new conversation continuation using the revised message and its preceding context.

Preserve previous response variants and conversation branches.

Conversation branching must not be treated as filesystem rollback. Previously completed operations may have persistent effects, and repeated execution must respect the current environment and existing approval policies.

## Scrolling

Automatically follow incoming content while the user is near the bottom of the conversation.

Suspend automatic scrolling when the user scrolls upward.

Preserve the reading position during streaming and agent activity.

Provide a scroll-to-bottom control when new content becomes available outside the current viewport.

## Attachments

Integrate attachment management directly into the message composer.

Support local uploads, hosted files, hosted directories, registered projects and generated artifacts.

Provide an on-demand browser for the permitted hosted filesystem.

Do not require project registration simply to attach an existing hosted file or directory.

Preserve existing Access, Manifest and Inline attachment semantics, presenting their configuration through contextual attachment controls.

Do not expose permanent attachment-management panels within the Projects workspace.

## Projects Integration

Chat and Projects must use the same underlying filesystem, workspace identities and execution infrastructure.

When Hermes successfully applies file modifications to the hosted filesystem, the Projects workspace must automatically reflect the resulting changes.

Preserve the distinction between pending work-machine modifications and changes already applied to the host.

File references within conversations should support opening the corresponding file in Projects.

Switching between Chat and Projects must preserve conversation drafts, attachments, scroll state, open editor tabs and running agent executions.

## Conversation Persistence

Preserve user messages, assistant messages, available reasoning summaries, tool calls, execution results, delegated agent activity, attachments, message edits and response variants.

Reopening a conversation must restore its actual chronological structure.

Use the existing canonical conversation system as the authoritative source of conversation state.

Handle event ordering, duplicate events, partial responses, reconnection and concurrent execution correctly.

Do not introduce redundant conversation stores that can silently diverge.

## Implementation Requirements

Inspect the existing frontend components, conversation models, event contracts, execution lifecycle, cancellation support, attachment mechanisms and filesystem synchronization services before implementation.

Reuse existing backend capabilities wherever possible.

Implement missing backend functionality where necessary to support the requested UI behavior rather than presenting simulated or nonfunctional controls.

Do not consider the work complete solely because the interface looks like ChatGPT.

Validate real conversation streaming, tool execution, agent delegation, cancellation, editing, rerunning, persistence, branching, scrolling and filesystem integration through functional tests and populated screenshots.

## Core Design Principle

The conversation is the central workspace.

User messages, assistant responses, available reasoning summaries, tool calls, delegated agent activity, execution progress and results must form one coherent, interactive conversation.

Hermes must remain a general-purpose assistant capable of conversation, research, planning, automation, document handling, coding and other existing capabilities.

Chat is how the user communicates with Hermes.

Projects is how the user directly interacts with the hosted filesystem.

The existing Hermes agent system connects both.

Prioritize high visual fidelity to ChatGPT, functional correctness, readability and interaction quality over decorative styling and permanently exposed controls.

---

## 31. Relationship between the two workspaces

| | Chat | Projects |
|---|---|---|
| Visual reference | ChatGPT | Visual Studio Code |
| Primary workspace | Conversation | Editor |
| Sidebar | Conversation history | File explorer |
| Primary input | Message composer | File editor |
| Agent activity | Inline chronological bubbles | Contextual activity panel |
| Attachments | Composer | Context menu actions |
| File modifications | Requested conversationally | Directly edited |
| Execution results | Messages and artifacts | Files and changes |
| Typography | Comfortable reading | Compact development |
| Styling | Soft message shapes | Flat IDE surfaces |
| Backend | Existing Hermes | Existing Hermes |
| Filesystem | Shared | Shared |
| Execution state | Shared | Shared |

The colour palette, dimensions, event contract, component hierarchy and branching presentation are proposed design decisions. Actual Hermes backend support for cancellation, streaming reasoning summaries, response branching and historical event persistence needs to be verified against the existing implementation.

**The final goal is ChatGPT's conversational experience combined with Hermes' actual autonomous execution capabilities, alongside a separate VS Code-style workspace. Neither interface should compromise the primary purpose of the other.**
