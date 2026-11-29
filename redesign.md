


# 1. What is wrong with the current design?

| Problem                      | What I can see in your screenshots                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| Excessive nesting            | Panels inside panels, surrounded by additional borders and padding                                        |
| Poor visual hierarchy        | Page headings, section headings and component headings repeat the same information                        |
| Wasted screen space          | A substantial portion of the screen is empty despite the interface feeling cluttered                      |
| Permanent inspector          | The right-hand panel occupies space even when nothing relevant is selected                                |
| Disconnected workflow        | Plans, Goals, Builds and Reviews appear to be independent destinations rather than related stages of work |
| Oversized components         | The Overview refresh button spans almost the entire workspace                                             |
| Poor information density     | Individual records occupy large areas while communicating relatively little                               |
| Inconsistent controls        | Different button styles, filters, cards and refresh controls across pages                                 |
| Weak record titles           | Plans and tasks display long prompts or investigation summaries as headings                               |
| Excessive technical metadata | UUIDs, timestamps, worker addresses and internal state names compete with meaningful information          |
| Unclear empty states         | Large empty containers without useful explanations or contextual actions                                  |
| Irrelevant global controls   | World-specific controls remain visible while managing operational work                                    |

There are also apparent functional inconsistencies that deserve investigation independently of the visual redesign.

- **Results:** A cancelled task simultaneously displays “Hermes is working; awaiting response…”.
- **Reviews and Builds:** The same run, `53e5ba91`, appears to be awaiting review in one view and accepted in another.
- **Tasks:** The main area asks you to select a task, while the inspector displays an apparently previously selected task.
- **Goals:** Two goals are classified as running, while the global status bar reports zero working operations and two waiting. These may represent different state definitions, but the distinction is not clear to the user.

These are not problems that a CSS redesign alone can resolve. The interface needs consistent selection, status and workflow semantics.

# 2. Redesign Work as an operational workspace

Use **Linear for work management, GitHub for implementation reviews and VS Code for technical inspection** as the primary design references.

Unlike Home, which is an immersive environment, Work should be structured, compact, practical and information-rich.

consolidate the eight horizontal tabs into a dedicated vertical workspace navigation.

```
OPERATIONS
│
├── Work
│   │
│   ├── Overview
│   ├── Project Portfolio
│   │
│   ├── INTELLIGENCE
│   │   └── Discoveries
│   │
│   ├── PLANNING
│   │   ├── Goals
│   │   └── Plans
│   │
│   ├── EXECUTION
│   │   ├── Tasks
│   │   └── Builds
│   │
│   └── OUTCOMES
│       ├── Reviews
│       └── Results
│
└── Activity
```

This retains every existing capability while establishing a meaningful hierarchy.

The categories represent different responsibilities within the same operational system. They do not imply that every task must pass through every stage.

# 3. Shared Work layout

All Work subpages should use the following structural foundation.

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ HERMESHA    Home    Chat    Work    Activity    Knowledge    Research       ● Live    ⚙  │
├──────────────────┬───────────────────────────────────────────────────────────────────────┤
│                  │                                                                       │
│ WORK             │  Active workspace title                          Contextual actions   │
│                  │                                                                       │
│ Overview         ├───────────────────────────────────────────────────────────────────────┤
│ Project Portfolio│                                                                       │
│                  │  Search      Project ▾       Status ▾       Sort ▾                    │
│ INTELLIGENCE     │                                                                       │
│ Discoveries      ├───────────────────────────────────────────────────────────────────────┤
│                  │                                                                       │
│ PLANNING         │                                                                       │
│ Goals            │                                                                       │
│ Plans            │                     PRIMARY WORKSPACE                                 │
│                  │                                                                       │
│ EXECUTION        │               Tables, records, timelines,                             │
│ Tasks            │                plans, reviews or evidence                             │
│ Builds           │                                                                       │
│                  │                                                                       │
│ OUTCOMES         │                                                                       │
│ Reviews      1   │                                                                       │
│ Results          │                                                                       │
│                  │                                                                       │
│ ──────────────── │                                                                       │
│ Autonomy     ▾   │                                                                       │
│ ● Enabled        │                                                                       │
├──────────────────┴───────────────────────────────────────────────────────────────────────┤
│ ● Connected       0 Active operations       2 Awaiting decisions          View Activity  │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

The inspector only opens when something is selected.

### Recommended dimensions

|Element|Specification|
|---|---|
|Global navigation|52–56px height|
|Work sidebar|200–220px width|
|Workspace header|56–64px height|
|Filter toolbar|40–44px height|
|Record rows|44–52px height|
|Contextual inspector|320–380px, collapsible|
|Workspace padding|20–24px|
|Status bar|26–28px|

The most important layout rule is to **remove the enclosing dashboard containers**. The workspace itself is the container.

---

# 4. Overview — Operational dashboard

 current Overview is essentially a collection of empty portfolio sections and a disproportionately large refresh button.

Overview should instead answer: **What is happening, what needs my attention and what has Hermesha accomplished?**

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Overview                                      Autonomy: Enabled  ▾  │
│                  │                                                                       │
│ ● Overview       │ ┌───────────────┐ ┌───────────────┐ ┌──────────────┐ ┌──────────────┐ │
│ Project Portfolio│ │ Active work   │ │ Needs decision│ │ Queued work  │ │ Completed    │ │
│                  │ │      0        │ │       2       │ │      0       │ │      3       │ │
│ INTELLIGENCE     │ └───────────────┘ └───────────────┘ └──────────────┘ └──────────────┘ │
│ Discoveries      │                                                                       │
│                  │ NEEDS YOUR ATTENTION                                                  │
│ PLANNING         │ ───────────────────────────────────────────────────────────────────── │
│ Goals            │ ◉ Missing test coverage      hermes-life-test    Plan approval     › │
│ Plans            │ ◉ Candidate changes          hl-demo-worker      Verify status     › │
│                  │                                                                       │
│ EXECUTION        │ ACTIVE WORK                                                           │
│ Tasks            │ ───────────────────────────────────────────────────────────────────── │
│ Builds           │ No operations currently executing.                                    │
│                  │                                                                       │
│ OUTCOMES         │ PROJECT PORTFOLIO                                     View all →      │
│ Reviews          │ ───────────────────────────────────────────────────────────────────── │
│ Results          │                                                                       │
│                  │ Project              Origin         State           Next action       │
│                  │ Hermes Life          User           Active          Open project      │
│                  │ Demo Worker          Autonomous     Review          Inspect          │
│                  │                                                                       │
│                  │ RECENT OUTCOMES                                                       │
│                  │ ───────────────────────────────────────────────────────────────────── │
│                  │ ✓ Investigation completed                              Nov 10        │
│                  │ ✓ Candidate evaluation completed                        Nov 09        │
│                  │ ■ Task cancelled                                        Nov 29        │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

The values above illustrate the layout using examples from your screenshots, not independently verified current operational counts.

### Overview content

|Section|Purpose|
|---|---|
|Summary metrics|Immediate operational awareness|
|Needs attention|Decisions requiring intervention|
|Active work|Actual ongoing execution|
|Project summary|Current project commitments|
|Recent outcomes|Meaningful completed or interrupted work|
|System health|Compact connectivity and execution health|
|Autonomy control|Configure or pause autonomous initiatives|

Every metric should open its relevant filtered view.

Overview is the one Work subpage where dashboard cards are appropriate. The remaining pages should primarily use structured records.

---

# 5. Discoveries — Opportunity and investigation inbox

current Discoveries page has two sets of counts, numerous filters, a large diagnostics description, multiple buttons and large empty sections.

redesign it as an **inbox of opportunities and findings**.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Discoveries                                  [Scan projects]     ··· │
│                  │                                                                       │
│ Overview         │ Attention (0)   New (1)   Investigating   Planning   History   All    │
│ Project Portfolio│                                                                       │
│                  │ Search discoveries...         Project ▾       Priority ▾              │
│ INTELLIGENCE     ├───────────────────────────────────────────────────────────────────────┤
│ ● Discoveries    │                                                                       │
│                  │ Finding                      Project            Status         Updated │
│ PLANNING         │ ───────────────────────────────────────────────────────────────────── │
│ Goals            │ Missing test coverage        hermes-life-test   Plan ready      Nov 9 │
│ Plans            │ Incomplete farewell method   hl-demo-worker     Historical      Nov 9 │
│                  │                                                                       │
│ EXECUTION        │                                                                       │
│ Tasks            │                                                                       │
│ Builds           │                                                                       │
│                  │                                                                       │
│ OUTCOMES         │                                                                       │
│ Reviews          │                                                                       │
│ Results          │                                                                       │
│                  │                                                                       │
│                  │ Last actual scan: unavailable                    Scan diagnostics ↗   │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

Selecting a discovery opens the shared inspector.

```
┌─────────────────────────────────┐
│ DISCOVERY                     × │
│                                 │
│ Missing test coverage           │
│                                 │
│ ● Plan ready                    │
│                                 │
│ PROJECT                         │
│ hermes-life-test                │
│                                 │
│ SOURCE                          │
│ main.py:2                       │
│                                 │
│ FINDING                         │
│ Missing automated tests.        │
│                                 │
│ EVIDENCE                        │
│ View source inspection →        │
│                                 │
│ LINKED WORK                     │
│ ✓ Investigation completed      │
│ ● Plan awaiting approval        │
│                                 │
│ [Open plan]                     │
│ [View evidence]                 │
│                                 │
│ More actions ···                │
└─────────────────────────────────┘
```

Technical information such as SSH usernames, worker addresses, scanner internals and fingerprints belongs in diagnostics, not the primary discovery interface.

---

# 6. Goals — Objective management

Goals should represent **what Hermesha intends to accomplish**, not necessarily what it is executing right now.

 current interface attempts to combine scheduler state, investigation results, implementation status and goal management within the same oversized cards.

I would use a compact issue-management interface.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Goals                                              [+ New goal]      │
│                  │                                                                       │
│ Overview         │ All (3)    Active    Waiting    Blocked    Completed    Failed         │
│ Project Portfolio│                                                                       │
│ Discoveries      │ Search goals...            Project ▾       Priority ▾       Origin ▾  │
│                  ├───────────────────────────────────────────────────────────────────────┤
│ PLANNING         │ Goal                         Project          Priority     Status      │
│ ● Goals          │ ───────────────────────────────────────────────────────────────────── │
│ Plans            │                                                                       │
│                  │ NEEDS DECISION                                                        │
│ EXECUTION        │ ◉ Add missing test coverage  hermes-life-test  High        Plan ready  │
│ Tasks            │                                                                       │
│ Builds           │ COMPLETED INVESTIGATIONS                                              │
│                  │ ✓ Verify fixture contents    hl-auto-demo      Normal      Complete    │
│ OUTCOMES         │                                                                       │
│ Reviews          │ ACCEPTED — NOT APPLIED                                                 │
│ Results          │ ✓ Improve farewell method    hl-demo-worker    Normal      Accepted    │
│                  │                                                                       │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

Selecting a goal opens its detail and related records.

The important distinction is:

|Information|Meaning|
|---|---|
|Goal state|Whether the requested objective has been achieved|
|Investigation state|Whether investigation has finished|
|Plan state|Whether implementation has been proposed or approved|
|Execution state|Whether a task or build is actually running|
|Review state|Whether a candidate requires a decision|
|Application state|Whether changes reached the host|

These can be presented together, but they must not be collapsed into a misleading generic `Running` status.

---

# 7. Plans — Structured proposals and approval

The Plans screenshot demonstrates one of your largest visual hierarchy problems.

An entire generated investigation paragraph is being used as the plan's title. This makes the interface difficult to scan.

A plan should have a concise title, summary and structured contents.

## Recommended master-detail layout

```
┌──────────────────┬───────────────────────────┬────────────────────────────────────────────┐
│ WORK             │ Plans                     │ Add missing test coverage                  │
│                  │                           │ hermes-life-test                           │
│ Overview         │ Search plans...           │                                            │
│ Project Portfolio│                           │ ● Awaiting approval                        │
│ Discoveries      │ Awaiting approval (1)     │                                            │
│ Goals            │ Approved                  │ OVERVIEW   STEPS   EVIDENCE   VERIFICATION  │
│ ● Plans          │ Completed                 ├────────────────────────────────────────────┤
│                  │                           │                                            │
│ EXECUTION        │ ┌───────────────────────┐ │ OBJECTIVE                                  │
│ Tasks            │ │ Add missing test      │ │ Establish automated test coverage          │
│ Builds           │ │ coverage              │ │ for the existing application.              │
│                  │ │ hermes-life-test      │ │                                            │
│ OUTCOMES         │ │ ● Awaiting approval   │ │ IMPLEMENTATION PLAN                        │
│ Reviews          │ └───────────────────────┘ │ ○ 1. Inspect existing behaviour            │
│ Results          │                           │ ○ 2. Establish test environment             │
│                  │ ┌───────────────────────┐ │ ○ 3. Implement regression tests            │
│                  │ │ Improve farewell     │ │ ○ 4. Verify candidate                       │
│                  │ │ method                │ │                                            │
│                  │ │ hl-demo-worker        │ │ ACCEPTANCE CRITERIA                         │
│                  │ │ ✓ Accepted            │ │ 6 criteria available                        │
│                  │ └───────────────────────┘ │                                            │
│                  │                           │ AUTHORIZATION                               │
│                  │                           │ Isolated candidate implementation only.     │
│                  │                           │                                            │
│                  │                           │ [Approve plan] [Request revision] [Reject]  │
└──────────────────┴───────────────────────────┴────────────────────────────────────────────┘
```

The implementation steps shown are illustrative.

The approval controls should remain visible while reading the plan, without requiring the user to scroll through a large generated report.

Approving a plan must retain the existing authorization boundary: isolated implementation, not automatic host modification.

---

# 8. Tasks — Execution management

current tasks looks like a hybrid of a conversation history, task board and execution inspector.

 remove the independent task conversation composer.

**Chat is where you communicate. Tasks is where you manage and inspect execution.**

Each actual execution should appear as a structured task record linked to its originating conversation.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Tasks                                          [New task]        ··· │
│                  │                                                                       │
│ Overview         │ Active    Queued    Blocked    Completed    Cancelled    Failed        │
│ Project Portfolio│                                                                       │
│ Discoveries      │ Search tasks...          Project ▾        Origin ▾         Sort ▾      │
│ Goals            ├───────────────────────────────────────────────────────────────────────┤
│ Plans            │                                                                       │
│                  │ Task                     Project        Origin     State       Updated  │
│ EXECUTION        │ ───────────────────────────────────────────────────────────────────── │
│ ● Tasks          │ Test project             Hermes Life    Chat       Cancelled   04:18  │
│ Builds           │ Test project             Hermes Life    Chat       Completed   01:44  │
│                  │ Test project             Hermes Life    Chat       Completed   Nov 28 │
│ OUTCOMES         │ Audit personality        Hermes Life    Chat       Completed   Nov 25 │
│ Reviews          │ Verify fixture contents  Demo project   Autonomous Completed   Nov 10 │
│ Results          │                                                                       │
│                  │                                                                       │
│                  │ Showing execution records                                             │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

Selecting a task should expose its execution detail.

```
┌──────────────────────────────────────────────┐
│ TASK DETAILS                               × │
│                                              │
│ Test project                                 │
│ ■ Cancelled                                  │
│                                              │
│ Project: Hermes Life                         │
│ Origin: User conversation                    │
│                                              │
│ TIMELINE                                     │
│ ● Request received                           │
│ ● Execution started                          │
│ ■ Cancelled by user                          │
│                                              │
│ RESULT                                       │
│ No final response was recorded.              │
│                                              │
│ [Open conversation]                          │
│ [Inspect execution]                          │
│ [View available evidence]                    │
│                                              │
│ ▸ Technical details                          │
└──────────────────────────────────────────────┘
```

The interface must distinguish `Cancelled` from `Failed`, even if existing historical records require reconciliation.

The main advantage of this approach is that you can inspect hundreds of tasks without scrolling through hundreds of large cards.

---

# 9. Builds — Implementation and evaluation

Builds should look more like a CI/CD execution environment.

The existing Builds page contains potentially useful information, but it is surrounded by too many containers and repeated headers.

## Recommended build list

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Builds                                                 Settings ··· │
│                  │                                                                       │
│ Overview         │ All    Running    Awaiting review    Passed    Failed    History       │
│ Project Portfolio│                                                                       │
│ Discoveries      │ Search builds...                Project ▾          Sort ▾              │
│ Goals            ├───────────────────────────────────────────────────────────────────────┤
│ Plans            │                                                                       │
│ Tasks            │ Run              Project         Verification   Review      Updated   │
│ ● Builds         │ ───────────────────────────────────────────────────────────────────── │
│                  │ #53e5ba91        hl-demo-worker  ✓ Verified     Accepted    Nov 9     │
│ OUTCOMES         │                                                                       │
│ Reviews          │                                                                       │
│ Results          │                                                                       │
│                  │                                                                       │
│                  │                                                                       │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

## Build detail

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ ← Builds                                                                      │
│                                                                               │
│ Improve farewell method                                      ✓ Verified      │
│ hl-demo-worker · Run #53e5ba91                                                 │
│                                                                               │
│ Accepted — not yet applied to host                                             │
│                                                                               │
│ ┌───────────┐   ┌──────────┐   ┌───────────┐   ┌──────────┐   ┌───────────┐   │
│ │ Prepare ✓ │───│Baseline ✓│───│Implement ✓│───│Evaluate ✓│───│Review    ✓│   │
│ └───────────┘   └──────────┘   └───────────┘   └──────────┘   └───────────┘   │
│                                                                               │
│ Overview    Changed files    Tests    Logs    Revisions    Evidence           │
│ ───────────────────────────────────────────────────────────────────────────── │
│                                                                               │
│ EVALUATION SUMMARY                                                            │
│                                                                               │
│ Baseline             Candidate              Latest revision                   │
│ View evidence        View evidence          #1 Passed                         │
│                                                                               │
│ CHANGED FILES                                                                 │
│ View candidate changes →                                                      │
│                                                                               │
│ NEXT ACTION                                                                   │
│ Candidate accepted. Host application remains a separate decision.            │
│                                                                               │
│ [Inspect accepted candidate]                                                   │
└───────────────────────────────────────────────────────────────────────────────┘
```

Each stage indicator must derive from verified execution records. A visual pipeline must not imply that every stage passed simply because the candidate was accepted.

The automatic revision setting should move into contextual build settings rather than occupying permanent space above the build list.

---

# 10. Reviews — Decision workspace

Reviews should not merely be a list of runs that redirect you to Builds.

That makes it a redundant navigation destination.

Reviews should be the dedicated interface for inspecting and making decisions about candidates.

I would model this like GitHub pull-request reviews.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Reviews                                                               │
│                  │                                                                       │
│ Overview         │ Awaiting decision    Accepted    Rejected    Revision requested        │
│ Project Portfolio│                                                                       │
│ Discoveries      ├───────────────────────────────────────────────────────────────────────┤
│ Goals            │ Improve farewell method                                              │
│ Plans            │ hl-demo-worker · Candidate #53e5ba91                                    │
│ Tasks            │                                                                       │
│ Builds           │ Verification: Passed       Review status: [authoritative state]      │
│                  │                                                                       │
│ OUTCOMES         │ Overview    Files changed    Tests    Acceptance criteria    History  │
│ ● Reviews        ├───────────────────────────────────────────────────────────────────────┤
│ Results          │                                                                       │
│                  │ FILES CHANGED                                                         │
│                  │                                                                       │
│                  │ greeter.py                                                            │
│                  │ ┌───────────────────────────────────────────────────────────────────┐ │
│                  │ │  - Previous implementation                                       │ │
│                  │ │  + Candidate implementation                                      │ │
│                  │ └───────────────────────────────────────────────────────────────────┘ │
│                  │                                                                       │
│                  │ TEST EVIDENCE                                                         │
│                  │ ✓ Verified candidate evaluation                                      │
│                  │                                                                       │
│                  │ [Accept candidate]   [Request revision]   [Reject]                    │
│                  │                                                                       │
│                  │ Acceptance does not apply changes to the host.                        │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

The decision buttons would only appear when the actual review state permits them.

### Builds versus Reviews

|Builds|Reviews|
|---|---|
|How was the candidate produced?|Is the candidate acceptable?|
|Execution stages|Decision and authorization|
|Environment details|Proposed changes|
|Test execution|Acceptance criteria|
|Logs and revision attempts|Accept, reject or request revision|
|Technical evidence|Human evaluation|

Both should operate on the same underlying implementation run and review records.

---

# 11. Results — Outcomes and evidence library

Results currently appears to be displaying the latest selected agent response.

That is too narrow a purpose for a Results workspace.

Results should provide access to durable outcomes produced by Hermesha, including investigations, technical reports, research findings, generated artifacts and completed work.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Results                                                               │
│                  │                                                                       │
│ Overview         │ All    Investigations    Implementations    Research    Artifacts     │
│ Project Portfolio│                                                                       │
│ Discoveries      │ Search results...          Project ▾           Date ▾                 │
│ Goals            ├───────────────────────────────────────────────────────────────────────┤
│ Plans            │                                                                       │
│ Tasks            │ Outcome                     Type            Project          Date     │
│ Builds           │ ───────────────────────────────────────────────────────────────────── │
│ Reviews          │ Fixture verification        Investigation   Demo project      Nov 10  │
│ ● Results        │ Farewell method candidate    Implementation  Demo Worker       Nov 9   │
│                  │ Personality audit           Report          Hermes Life       Nov 25  │
│                  │                                                                       │
│                  │                                                                       │
│                  │                                                                       │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

Opening a result displays the actual outcome in a readable document-style interface.

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ ← Results                                                                      │
│                                                                               │
│ Personality audit                                                              │
│ Hermes Life · Nov 25                                                           │
│                                                                               │
│ Summary    Full report    Evidence    Artifacts    Related work                │
│ ───────────────────────────────────────────────────────────────────────────── │
│                                                                               │
│                         AUDIT REPORT                                          │
│                                                                               │
│ The investigation examined the existing personality and memory                │
│ integration against the approved development requirements.                    │
│                                                                               │
│ Findings                                                                      │
│                                                                               │
│ [Actual stored report content]                                                │
│                                                                               │
│                                                                               │
│ Related records                                                               │
│ Conversation ↗        Task ↗        Evidence ↗                               │
│                                                                               │
│ Copy report       Export       Open conversation                              │
└───────────────────────────────────────────────────────────────────────────────┘
```

Not every casual conversation needs to generate an operational result. Ordinary chat history remains in Chat.

Cancelled operations without a final result should expose their available evidence and termination status, not a perpetual working indicator.

---

# 12. Project Portfolio — Strategic project management

I would separate Project Portfolio from Overview.

Overview describes the current operational situation.

Project Portfolio manages longer-running commitments, whether initiated by you or autonomously by Hermesha.

```
┌──────────────────┬───────────────────────────────────────────────────────────────────────┐
│ WORK             │ Project Portfolio                       [+ New project]   Register   │
│                  │                                                                       │
│ Overview         │ Active    Proposed    Paused    Completed    Archived                  │
│ ● Portfolio      │                                                                       │
│ Discoveries      │ Search projects...               Origin ▾          Priority ▾         │
│ Goals            ├───────────────────────────────────────────────────────────────────────┤
│ Plans            │                                                                       │
│ Tasks            │ Project          Origin       Status        Milestones    Next action │
│ Builds           │ ───────────────────────────────────────────────────────────────────── │
│ Reviews          │ Hermes Life      User         Active        View progress  Open       │
│ Results          │ Demo Worker      Autonomous   Review        View progress  Inspect    │
│                  │                                                                       │
│                  │                                                                       │
│                  │                                                                       │
│                  │                                                                       │
└──────────────────┴───────────────────────────────────────────────────────────────────────┘
```

Opening a project should produce a dedicated project detail workspace.

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ ← Project Portfolio                                                            │
│                                                                               │
│ HERMES LIFE                                                  ● Active         │
│ Personal autonomous AI environment                                             │
│                                                                               │
│ Overview   Roadmap   Discoveries   Goals   Work   Decisions   Knowledge        │
│ ───────────────────────────────────────────────────────────────────────────── │
│                                                                               │
│ CURRENT OBJECTIVE                                                             │
│ Improve application architecture and operational reliability.                  │
│                                                                               │
│ MILESTONES                                                                    │
│ ○ Unified UI                                                                  │
│ ○ Persistent memory                                                           │
│ ○ Autonomous execution reliability                                             │
│                                                                               │
│ RELATED WORK                                                                  │
│ Plans, tasks, builds, reviews and results associated with this project.         │
│                                                                               │
│ AUTONOMY AND PERMISSIONS                                                       │
│ View authorized scope, scheduling policy and resource budgets.                 │
│                                                                               │
│ [Open in Projects editor]    [Discuss with Hermesha]                           │
└───────────────────────────────────────────────────────────────────────────────┘
```

This allows you to manage a project holistically without repeatedly switching between unrelated tabs to reconstruct its status.

---

# 13. Introduce a linked work lifecycle

This is the most important functional improvement I would make.

Currently, you can navigate between Goals, Plans, Tasks, Builds and Results, but the interface doesn't clearly communicate how individual records relate to each other.

Every relevant development record should expose its connected lifecycle.

```
Discovery ──→ Goal ──→ Investigation ──→ Plan
                                           │
                                           ▼
                                        Build
                                           │
                                           ▼
                                       Evaluation
                                           │
                                           ▼
                                        Review
                                           │
                                           ▼
                                    Approved application
```

Within an actual record, this could appear as a compact linked navigation strip.

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Add missing test coverage                                               │
│ hermes-life-test                                                        │
│                                                                         │
│ ✓ Discovery  →  ✓ Investigation  →  ● Plan approval  →  ○ Build        │
│                                                                         │
│ Current blocker: awaiting authorization to implement.                   │
└─────────────────────────────────────────────────────────────────────────┘
```

Every existing stage is clickable and resolves its actual record.

Stages not yet created are identified as pending, not fabricated as existing records.

For research, study, general assistance and other activities, the lifecycle should adapt to their actual workflows rather than forcing everything through a software build pipeline.

---

# 14. Improve the visual design system

Your existing colour scheme is not fundamentally bad. The problem is that the teal background is applied too uniformly.

There is insufficient distinction between the background, interactive surfaces, selected records and elevated content.

 retain Hermesha's teal identity but make the operational workspace more neutral.

|Design token|Recommended colour|
|---|---|
|Application background|`#0B1419`|
|Navigation background|`#101C23`|
|Main workspace|`#111E25`|
|Elevated surface|`#182831`|
|Hovered row|`#1C3039`|
|Selected row|`#203B42`|
|Structural border|`#293D46`|
|Primary text|`#E4EDF2`|
|Secondary text|`#A0B1BA`|
|Muted text|`#758B95`|
|Hermesha accent|`#66CCB2`|
|Running|`#60A5FA`|
|Successful|`#4ADE80`|
|Waiting / approval|`#FBBF24`|
|Failed|`#F87171`|
|Cancelled|`#94A3B8`|

### Typography and density

|Element|Target|
|---|---|
|Page heading|22–24px, semibold|
|Section heading|14–16px, semibold|
|Record title|14px, medium|
|Body text|13–14px|
|Secondary metadata|12px|
|Buttons|32–36px height|
|Status badges|20–24px height|
|Border radius|5–8px|
|Font|Inter or existing equivalent|

Use fewer uppercase headings, less letter spacing and more conventional typography.

Your current interface communicates a futuristic control-panel aesthetic, but this should primarily be retained in Home. Work should prioritize clarity and productivity.

---

# 15. What I would remove from the current Work UI

|Current element|Replacement|
|---|---|
|Eight horizontal pill tabs|Grouped vertical Work navigation|
|Permanently empty right panel|On-demand contextual inspector|
|Full-width refresh buttons|Compact refresh action|
|Nested bordered panels|Flat workspace surfaces|
|Large cards for every goal and task|Compact tables or list rows|
|Full investigation text as a title|Concise meaningful title|
|Permanently visible UUIDs|Expandable technical details|
|Worker IP and SSH information|Execution diagnostics|
|World room selector|Home-only control|
|World motion and bubble toggles|Home-only controls|
|Duplicate Chat and Project shortcuts|Canonical navigation|
|Repeated page and component headings|One workspace heading|
|Separate task composers|Link to canonical Chat|
|Reviews redirecting to Builds for decisions|Shared review detail directly accessible|
|Results following an unrelated latest task|Searchable durable outcomes|
|Repeated manual refresh requirements|Shared event-driven updates where supported|

---

# 16. The overall direction

establish four distinct design languages within Hermesha while retaining the same colours, icons and typography.

|Workspace|Reference|Experience|
|---|---|---|
|Home|Living operations facility|Immersive and observational|
|Chat|ChatGPT|Conversational and spacious|
|Projects|VS Code|Technical and compact|
|Work|Linear + GitHub|Structured and operational|

The application should not look like the same dashboard repeated with different content.

# 17. Recommended implementation order

Do not ask Hermes to redesign all eight pages independently. That is likely to reproduce the inconsistencies you currently have.

|Phase|Implementation|
|---|---|
|**1**|Audit existing Work components, state ownership and linked records|
|**2**|Correct contradictory statuses, counts and stale inspector selections|
|**3**|Establish the shared Work shell and vertical navigation|
|**4**|Create reusable record tables, filters, status badges and contextual details|
|**5**|Implement Overview and Project Portfolio|
|**6**|Integrate Discoveries, Goals and Plans|
|**7**|Integrate Tasks and Builds|
|**8**|Integrate Reviews and Results|
|**9**|Implement linked lifecycle navigation and cross-workspace actions|
|**10**|Verify responsiveness, execution integrity and existing functionality|

# 18. Governing redesign instruction

 incorporate the following into the existing `hermesha-unified-ui-spec.md` under the Work section, rather than creating another competing specification.

## Work — Unified Operational Workspace

Work is Hermesha's structured operational management environment. It provides a coherent interface for inspecting, directing, reviewing and managing user-directed and autonomous work.

Use Linear-style work management, GitHub-style candidate reviews and conventional technical execution interfaces as design references.

Work must not consist of independent legacy dashboards embedded inside a shared navigation container.

### Navigation

Provide a dedicated Work sidebar containing:

- Overview
    
- Project Portfolio
    
- Intelligence: Discoveries
    
- Planning: Goals and Plans
    
- Execution: Tasks and Builds
    
- Outcomes: Reviews and Results
    

All destinations must consume the same authoritative work graph, execution records, authorization policies and event infrastructure.

### Layout

Use a continuous, edge-to-edge workspace with compact navigation, contextual toolbars, searchable record lists and appropriate detail views.

Remove redundant outer containers, repeated headings, excessive padding, oversized refresh controls and permanently empty inspectors.

The contextual inspector opens only when relevant content is selected. Full-width detail views may be used for structured plans, candidate reviews, diffs, execution logs and reports.

World-specific controls must remain within Home rather than occupying operational workspaces.

### Workspace responsibilities

Overview summarizes current work, pending decisions, project commitments, recent outcomes and system health.

Project Portfolio manages project objectives, proposals, milestones, permissions, autonomy and long-term progress.

Discoveries manages observations, findings, opportunities and investigation leads.

Goals manages intended outcomes and their actual lifecycle state.

Plans presents evidence-backed proposals, implementation steps, acceptance criteria and authorization actions.

Tasks manages actual execution records linked to their originating conversations and objectives.

Builds presents isolated implementation runs, evaluation environments, tests, revisions and technical evidence.

Reviews supports candidate inspection and explicit acceptance, rejection or revision decisions.

Results provides searchable access to durable reports, findings, artifacts and operational outcomes.

### Shared workflow integration

All relevant records must expose their linked upstream and downstream work through canonical identifiers.

The user must be able to navigate between discoveries, goals, investigations, plans, tasks, builds, reviews and results without losing project or record context.

Workflows must adapt to the actual task domain. Do not require software-development stages for research or general personal assistance.

### State integrity

All status indicators, counts, filters, approval controls and execution timelines must reflect authoritative backend records.

Do not display cancelled tasks as running, accepted candidates as awaiting review, unrelated inspector selections or fabricated execution progress.

Distinguish goal completion, task completion, candidate verification, candidate acceptance and host application.

### Visual requirements

Use compact, readable record tables and lists for routine management. Reserve dashboard cards for meaningful Overview summaries.

Use restrained dark surfaces, subtle borders, consistent spacing, accessible typography and Hermesha's existing teal accent identity.

Technical metadata, raw events, UUIDs, worker addresses and diagnostics must remain available through contextual inspection without dominating the primary interface.

### Implementation constraints

Reuse existing services, records, permissions and functional components where appropriate.

Do not introduce a second scheduler, work graph, conversation system, review engine or competing execution state.

Preserve all existing valid operational capabilities while correcting the presentation architecture and confirmed state inconsistencies.

The redesign is complete only when Work operates as one integrated operational management environment rather than a collection of independently styled legacy pages.

---

## assessment of the current UI

|Area|Rating|
|---|--:|
|Product concept|9/10|
|Functional scope|8/10|
|Information architecture|4/10|
|Visual hierarchy|3/10|
|Screen utilization|4/10|
|Workflow presentation|4/10|
|Visual consistency|5/10|
|Operational usability|4/10|

These ratings are qualitative assessments based on your screenshots, not source-code or runtime verification.

**The underlying concept is worth preserving. The presentation architecture needs substantial restructuring, not another round of cosmetic styling.**

My principal design decisions are introducing vertical Work navigation, making Project Portfolio independent of Overview, removing duplicate task conversation interfaces and turning Reviews and Results into useful dedicated workspaces. These are proposed changes to your existing design, not verified descriptions of the implementation. The apparent state contradictions should be investigated against actual backend records before redesigning their presentation.