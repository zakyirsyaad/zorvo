# Which token goes where in Zaky Design

Decides the 23 groups that AGENTS.md §3 lists as "Not decided for Zaky Design yet". For these groups, use this file instead of asking or guessing. Everything else in AGENTS.md still applies. Decided on 2026-12-30, before any screens existed: if a real screen shows a choice is wrong, change it here.

## Colour

| Group | Use |
|---|---|
| Surfaces | `--color-bg-base-canvas` the window. `--color-bg-base-section` a zone of it, such as a sidebar or toolbar band. `--color-bg-base-surface` cards, tables, fields. `--color-bg-base-raised` a card on a card, or a sticky bar. `--color-bg-base-elevated` menus, popovers, dialogs. In dark, canvas and section are both black: separate them with a line. |
| Text emphasis | `--color-fg-base-primary` headings, body, values. `--color-fg-base-secondary` labels, helper text, table headers. `--color-fg-base-tertiary` metadata and placeholders; never the only place something important is said. |
| Action emphasis | Accent `primary`: one per view, the main action. Accent `secondary`: every other button. Accent `ghost`: toolbars and row actions. Negative `secondary`: opens a destructive step. Negative `primary`: only the button that confirms it. |
| Status colours | `-subtle` with the matching `--color-fg-intent-*` text for banners, badges and field messages. `-strong` only for a status that must interrupt. Always with an icon or words, never colour alone. |
| Selected states | `selected-neutral` current item in navigation and lists. `selected-accent` options the user turned on: filters, chosen rows, toggles. `selected-solid` the active part of a segmented control. |
| Icon colours | `--icon-color-default` controls and toolbars. `--icon-color-strong` next to primary text of equal weight. `--icon-color-subtle` inline metadata and empty states. |

## Typography

| Group | Use |
|---|---|
| Large headings | `headline-lg` the page title, one per page. `headline-md` main sections of a page. `display-lg` only onboarding and marketing pages. |
| Titles | `title-lg` sections inside a page region. `title-md` dialogs, sheets and panels. `title-sm` cards and settings groups. |
| Body text | `body-md` default. `body-sm` tables, helper text and dense panels. `body-lg` one intro paragraph under a page title. |
| Strong weight | `base` by default. `strong` for button labels, table headers, the current navigation item and emphasis inside body text. Not on headings, which are already medium weight, except `display` and `headline` on onboarding and marketing pages. |

## Spacing and size

| Group | Use |
|---|---|
| Padding | `--spacing-inset-xs` badges and tags. `--spacing-inset-sm` buttons, fields, menu items, table cells. `--spacing-inset-md` cards and panels. `--spacing-inset-lg` dialogs and sheets. `--spacing-inset-xl` empty states. |
| Gaps in grids | `--spacing-gap-md` default for card grids. `--spacing-gap-sm` dense lists. `--spacing-gap-xs` icon grids. `--spacing-gap-lg` between page panels. `--spacing-gap-xl` marketing pages. |
| Gaps in rows | `--spacing-inline-md` default: buttons in a group, label and value. `--spacing-inline-sm` tightly related parts, such as text and its badge. `--spacing-inline-xs` parts that read as one. `--spacing-inline-lg` between toolbar groups. `--spacing-inline-xl` between header regions. Icon to label uses the icon's own `-gap` token. |
| Page sections | `--spacing-section-md` default. `--spacing-section-sm` settings groups. `--spacing-section-xs` inside panels. `--spacing-section-lg` and `--spacing-section-xl` onboarding and marketing. |
| Control and field heights | `md` default. `sm` in toolbars and tables. `lg` the main action in onboarding. A control and a field in one row use the same size. |

## Lines, corners and planes

| Group | Use |
|---|---|
| Lines | `--border-subtle` between table rows. `--border-divider` between siblings. `--border-container` around cards, fields and overlays. `--border-section` between major zones, such as sidebar and content. `--border-strong` drop targets only. |
| Control corners | `--shape-control-base` default. `--shape-control-compact` checkboxes, tags and controls inside another control. `--shape-control-soft` one prominent field per view, such as the main search. |
| Surface corners | `--shape-surface-base` cards. `--shape-surface-subtle` a box inside a card. `--shape-surface-raised` raised cards. `--shape-surface-soft` large panels. `--shape-surface-expressive` onboarding and marketing. |
| Overlay corners | `--shape-overlay-compact` tooltips and menus. `--shape-overlay-base` popovers and toasts. `--shape-overlay-modal` dialogs. `--shape-overlay-soft` side sheets. |
| Planes | `--plane-section` page zones. `--plane-surface` cards. `--plane-raised` sticky bars and cards on cards. Always the full recipe from AGENTS.md §3, Elevation. |

## Layout and motion

| Group | Use |
|---|---|
| Content width | `--layout-page-container` the page. `--layout-content-constrained-max-width` forms and settings. `--layout-content-reading-max-width` long text. |
| Dialogs and side sheets | `--layout-overlay-dialog-sm-width` confirmations. `--layout-overlay-dialog-md-width` forms. `--layout-overlay-dialog-lg-width` two columns or a preview. `--layout-overlay-sheet-width` details. `--layout-overlay-sheet-wide-width` editing. |
| Motion | `enter` and `exit` things that appear and leave. `replace` content swapped in place, such as tabs. `feedback` hover, press and toggles. `emphasize` one important change the user caused. `attention` something the user must notice; plays once. |
