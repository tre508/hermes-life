

The Projects tab should feel almost identical to opening VS Code, with Hermesha-specific functionality integrated into its menus and commands.

## 1. Proposed design

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ H  File  Edit  Selection  View  Go  Help     ← →   hermes-life       Chat  Projects │
├────┬──────────────────────────┬─────────────────────────────────────────────────────┤
│    │ EXPLORER             ··· │                                                     │
│ ▣  │                          │  README.md ×    config.py ×    main.py ×            │
│    │ ˅ OPEN EDITORS           ├─────────────────────────────────────────────────────┤
│ ⚲  │   README.md              │  hermes-life › config › config.py                   │
│    │   config.py              ├─────────────────────────────────────────────────────┤
│ ⑂  │   main.py                │                                                     │
│    │                          │   1  import os                                      │
│    │ ˅ HERMES-LIFE    ＋ ↻ −  │   2  from pathlib import Path                       │
│    │  ▸ .hermes               │   3                                                 │
│    │  ▸ .pytest_cache         │   4  class Configuration:                          │
│    │  ▸ .venv                 │   5      def __init__(self):                       │
│    │  ˅ config                │   6          self.root = Path.cwd()                │
│    │      config.py        M  │   7          self.settings = {}                    │
│    │      settings.json       │   8                                                 │
│    │  ▸ docs                  │   9      def load_settings(self):                   │
│    │  ▸ frontend              │  10          return self.settings                   │
│    │  ▸ hermes_life           │  11                                                 │
│    │  ▸ scripts               │                                                     │
│    │  ▸ tests                 │                                                     │
│    │    .gitignore            │                                                     │
│    │    autonomy.md           │                                                     │
│    │    pyproject.toml        │                                                     │
│    │    README.md             │                                                     │
│    │    start.sh              │                                                     │
│    │                          │                                                     │
│    │                          │                                                     │
│    │                          │                                                     │
│    ├──────────────────────────┤                                                     │
│    │ ▸ OUTLINE                │                                                     │
│    ├──────────────────────────┤                                                     │
│ ⚙  │ ▸ TIMELINE               │                                                     │
├────┴──────────────────────────┴─────────────────────────────────────────────────────┤
│ ⑂ main*  ↻  × 0  ⚠ 0   Host connected          Ln 5, Col 12   Spaces: 4   Python   │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

### The important change

I would remove the second navigation rail proposed in the previous design.

You do not need a global Hermesha sidebar, an IDE activity bar and a file explorer all sitting beside one another.

When Projects is active, the existing global navigation should collapse or be accessible through the Hermesha application menu.

This gives Projects the same recognizable silhouette as VS Code.

## 2. Visual identity

Use the VS Code colour scheme almost directly. Do not attempt to reinterpret every surface using Hermesha's existing teal styling.

| Element | Colour |
|---|---|
| Editor background | `#1F1F1F` |
| Explorer background | `#181818` |
| Activity bar | `#181818` |
| Title bar | `#181818` |
| Status bar | `#181818` |
| Active editor tab | `#1F1F1F` |
| Inactive editor tab | `#181818` |
| Panel separator | `#2B2B2B` |
| Primary text | `#CCCCCC` |
| Secondary text | `#9D9D9D` |
| Selected file | `#37373D` |
| Hover background | `#2A2D2E` |
| Active accent | `#0078D4` |

These are proposed colours based on the Dark Modern aesthetic.

Hermesha's branding can remain in the application icon and global navigation. It does not need to influence every editor component.

## 3. Use authentic IDE components

Rather than approximating the appearance with existing Hermesha dashboard components, use components specifically designed for an editor environment.

| Component | Recommended implementation |
|---|---|
| Code editor | Monaco Editor |
| Interface icons | VS Code Codicons |
| File-type icons | Material Icon Theme-style icons |
| Editor tabs | VS Code-style tab components |
| File explorer | Virtualized hierarchical tree |
| Panel resizing | Draggable split panes |
| Context menus | Native IDE-style menus |
| Command palette | Keyboard-driven searchable overlay |
| Change comparison | Monaco Diff Editor |
| Typography | Segoe UI or system sans-serif |
| Code typography | Consolas or JetBrains Mono |

The combination of **Monaco Editor, Codicons and VS Code-style layout proportions** would significantly reduce the impression that this is a custom web dashboard.

## 4. Remove these elements from the current design

| Current element | Replacement |
|---|---|
| Large Hermesha Command Centre button | Small application branding |
| Expanded global navigation | Application menu |
| Cyan outlined buttons | Flat menu actions |
| Saturated teal background | Neutral charcoal |
| Attachment management card | Right-click → Attach to Chat |
| No files attached strip | Remove |
| Sync to work machine button | Source Control menu |
| Review changes button | Source Control view |
| Nonfunctional terminal | Hidden until implemented |
| Multiple status badges | Single IDE status bar |
| Outer workspace border | Remove |
| Workspace padding | Remove |
| Rounded explorer container | Full-height flat sidebar |

## 5. Instructions to give the coding agent

# Projects Workspace — High-Fidelity VS Code Design

## Design Objective

The Projects workspace must visually and behaviorally resemble Visual Studio Code as closely as practical.

Do not create another custom IDE-inspired dashboard.

Use Visual Studio Code's Dark Modern interface as the direct visual implementation reference. Replicate its layout architecture, proportions, typography, iconography, surface treatments, navigation conventions and editor interactions.

The intended result should feel like VS Code operating within Hermesha, rather than a Hermesha dashboard containing IDE components.

## Layout

Implement a full-viewport IDE workspace consisting of:

- Compact title bar and application menu.
- Single vertical IDE activity bar.
- Resizable Explorer sidebar.
- Tabbed central editor.
- File breadcrumbs.
- Optional collapsible bottom panel.
- Single compact status bar.

Remove enclosing workspace containers, outer margins, decorative borders and unnecessary padding.

Every structural region must connect directly to adjacent regions.

Do not introduce a second permanently visible navigation sidebar. Make the wider Hermesha navigation accessible through the application menu or a collapsible navigation overlay.

## Visual Reference Fidelity

Use VS Code's Dark Modern theme as the initial visual baseline.

Use neutral charcoal backgrounds, subtle separators, standard file icons, compact typography and restrained active-state colours.

Do not apply the existing Hermesha dashboard button styles, card styles, teal backgrounds or decorative cyan outlines to the Projects workspace.

The Projects workspace should have its own isolated design tokens and component styling.

## Component Implementation

Prefer Monaco Editor for source code viewing and editing.

Use VS Code Codicons for IDE interface iconography and an appropriate file-type icon system.

The Explorer must reproduce conventional IDE file-tree behavior, including consistent indentation, compact rows, expandable directories, contextual toolbar actions, file decorations and right-click menus.

The editor must support multiple tabs, breadcrumbs, syntax highlighting, line numbers and appropriate document previews.

Use Monaco Diff Editor or an equivalent component for change comparisons.

## Layout Dimensions

Use the following desktop defaults:

- Title bar: 35–40 px.
- Activity bar: 48 px wide.
- Explorer: 260 px wide, resizable.
- Explorer rows: 22–24 px high.
- Editor tabs: 35 px high.
- Breadcrumb bar: 24 px high.
- Status bar: 22–24 px high.
- Interface font: 13 px.
- Editor font: 14 px.
- Structural padding: 0 px.
- Structural border radius: 0 px.
- Structural separators: 1 px.

## Hermesha Integration

Preserve the existing Hermes agent system, hosted filesystem, project registration, synchronization, change review and permission infrastructure.

Integrate Hermesha-specific capabilities through established IDE interaction patterns:

- Attach to Chat through file and folder context menus.
- Workspace synchronization through Source Control and the command palette.
- Agent-generated changes through change decorations and diff views.
- Agent execution status through the status bar and activity panel.
- Open hosted directories through an Open Folder dialog.
- Switch to Chat through shared application navigation.

Do not create permanent control panels for these capabilities.

Chat remains a separate, general-purpose conversational interface.

Projects remains a direct filesystem and editor interface.

Both share the underlying filesystem and execution state.

## Explicit Restrictions

Do not use:

- Dashboard cards.
- Multiple stacked navigation bars.
- Permanently visible attachment panels.
- Preset directory buttons.
- Outlined buttons for routine file operations.
- Decorative cyan borders.
- Large administrative headings.
- Permanently expanded empty bottom panels.
- Nonfunctional feature placeholders.
- Generic text areas as substitutes for code editors.

## Implementation Process

First establish the visual shell using VS Code as the reference.

Populate it with a real project directory and open source files.

Validate the layout, typography, icon sizes, file-tree density, editor tabs and panel proportions before integrating additional controls.

Do not consider the work complete merely because the required components exist.

Compare screenshots of the populated implementation directly against VS Code.

The target is high visual fidelity, not a loose interpretation of an IDE.

Preserve existing backend functionality and inspect the current frontend dependencies before replacing components or introducing new libraries.

## 6. The intended balance

| Design influence | Proportion |
|---|---:|
| VS Code visual design | 95% |
| Hermesha-specific visual branding | 5% |
| Existing Hermes agent capabilities | 100% retained |

These percentages describe the intended design direction, rather than measurable implementation requirements.
