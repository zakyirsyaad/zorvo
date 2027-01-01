# Zaky Design system — rules for AI coding tools

Generated from **Zaky Design** on 2026-12-29 by designsystems.surf. Don't edit by hand: change the system and export again. Checks at export: 0 blockers, 2 warnings.

This project's UI is built from the Zaky Design system: its **tokens**, CSS custom properties in `tokens.css` (§3). Read this whole file before you write or change UI. When a rule here and your habits disagree, this file wins.

## About Zaky Design

What this product is and why the system is the way it is. Use it to decide what the rules below leave open.

How it's used: on: both, equally.

Key decisions:
- fg.action.accent.on-color: Dark → neutral.800: fg.action.accent.on-color fails 4.5:1 on accent.primary.fill (Dark): the nearest step that passes.
- bg.intent.accent.strong: Dark → brand.700: fg.base.on-color fails 4.5:1 on accent.strong (Dark): the nearest step of brand that passes.
- focus.inner: Light → neutral.500: focus.inner fails 3:1 on focus.default (Light): the nearest step that passes.
- focus.default: Light → brand.700: focus.default fails 3:1 on 5 backgrounds (Light): the nearest step that passes.
- border.base.strong: Dark → neutral.300: border.base.strong fails 3:1 on 5 backgrounds (Dark): the nearest step that passes.

## 1. Setup

Do these once per project. If they are already done, skip to §2.

1. **Tokens.** Put `fonts.css` and `tokens.css` next to your global stylesheet and import them first, `fonts.css` before `tokens.css` (Next.js: `app/globals.css`):
   ```css
   @import "./fonts.css";
   @import "./tokens.css";
   ```
2. **Theme and density** on the root element: `<html lang="en" data-theme="dark" data-density="default">`. If the project uses next-themes (the shadcn starter does), give its `ThemeProvider` `attribute="data-theme"` instead of `"class"`, so its toggle sets the attribute the tokens read (the dark theme also answers to the `.dark` class, so a class toggle keeps working for it).
3. **Page defaults** in the global stylesheet, after the import:
   ```css
   body {
     background: var(--color-bg-base-canvas);
     color: var(--color-fg-base-primary);
     font-family: var(--type-body-md-base-family);
     font-size: var(--type-body-md-base-size);
     line-height: var(--type-body-md-base-line-height);
     letter-spacing: var(--type-body-md-base-letter-spacing);
   }
   ```
4. **Fonts.** The tokens name the fonts: **Inter** (500, 600) for display, headline, title; **Inter** (400, 500) for body, label, caption; **IBM Plex Mono** (400, 500) for mono. `fonts.css` (next to `tokens.css`, imported before it) loads them: Inter, IBM Plex Mono from Google Fonts. Without them the text falls back to the system font.

## 2. Rules

1. **Tokens only.** Every colour, space, size, radius, border width, shadow, z-index, font property, duration and easing is a token: `var(--color-fg-base-primary)`. No hex, `rgb()`, `hsl()`, colour names, or `px`/`rem`/`em` numbers. `0`, `%`, `fr` and `auto` are fine.
2. **Semantic tokens only**, the ones in §3 and in `TOKENS.md` (next to this file). `tokens.css` also holds the scales they point to (`--color-brand-600`, `--spacing-space-400`, `--radius-md`, `--type-scale-*`, `--depth-*`, `--shadow-*`, `--motion-duration-*`, `--layout-scale-*`, `--icon-size-*`): never use those in UI code. Don't invent token names: if a name is in neither §3 nor `TOKENS.md`, it doesn't exist.
3. **Text** with the `--type-<style>-*` tokens. Never a font size, weight or line height of your own.
4. **Themes** (Dark, Light) come from `data-theme="light"` on `<html>` (or any subtree; `data-theme="dark"` switches a subtree back to the default). The tokens switch by themselves. Never `prefers-color-scheme` queries, Tailwind `dark:` or a second set of colours. A theme toggle only sets the attribute.
5. **Density** comes from `data-density="compact" | "default" | "comfortable"` on `<html>` or any container. Never a second set of spacing values.
6. **Text on a background** only in the pairs of §4. Text on a strong fill (`--color-bg-intent-*-strong`, primary action fills) is the matching `on-color` / `on-tint` token.
7. **Focus.** Anything interactive you build yourself gets the focus ring of §4.
8. **Styling method.** Plain CSS or CSS Modules with `var(--token)`. With Tailwind, only the var shorthand: `p-(--spacing-inset-md)`, `gap-(--spacing-stack-md)`, `bg-(--color-bg-base-surface)`, `text-(--color-fg-base-secondary)`, `rounded-(--shape-surface-base)`. Never Tailwind's own scale (`p-4`, `gap-2`, `text-sm`, `font-semibold`, `bg-white`, `text-gray-500`, `rounded-lg`, `shadow-md`), shadcn's theme names (`bg-background`, `text-muted-foreground`, `border-input`, `bg-primary`) or inline numbers (`style={{ padding: 16 }}`).
9. **No token fits?** Use the closest one and leave a comment `/* design-system: wanted … */`. Don't invent a value.
10. **Check before you finish.** Run `node dss-check.mjs` (next to this file; it reads `app`, `src` and `components`, or the folders you pass). It lists hard-coded values, token names that don't exist and text on backgrounds outside §4, with file and line. Fix each, run it again, and say you're done only when it passes.

## 3. Tokens

How the tokens are named, and which one goes where in Zaky Design. Every semantic token with its values per theme and density is in `TOKENS.md`: open it when you need a name that isn't here. A name in neither file doesn't exist.

### Which token goes where in Zaky Design

Not decided for Zaky Design yet: Surfaces (`--color-bg-base-canvas`, `--color-bg-base-section`, `--color-bg-base-surface`, `--color-bg-base-raised`, `--color-bg-base-elevated`); Text emphasis (`--color-fg-base-primary`, `--color-fg-base-secondary`, `--color-fg-base-tertiary`); Action emphasis (`--color-bg-action-accent-primary-*`, `--color-bg-action-accent-secondary-*`, `--color-bg-action-accent-ghost-*`, `--color-bg-action-negative-primary-*`, `--color-bg-action-negative-secondary-*`); Status colours (`--color-bg-intent-negative-*`, `--color-bg-intent-warning-*`, `--color-bg-intent-positive-*`, `--color-bg-intent-info-*`); Selected states (`--color-bg-state-selected-accent-*`, `--color-bg-state-selected-neutral-*`, `--color-bg-state-selected-solid-*`); Large headings (`--type-display-lg-*`, `--type-headline-lg-*`, `--type-headline-md-*`); Titles (`--type-title-lg-*`, `--type-title-md-*`, `--type-title-sm-*`); Body text (`--type-body-lg-*`, `--type-body-md-*`, `--type-body-sm-*`); Strong weight (`--type-<style>-base-*`, `--type-<style>-strong-*`); Padding (`--spacing-inset-xs`, `--spacing-inset-sm`, `--spacing-inset-md`, `--spacing-inset-lg`, `--spacing-inset-xl`); Gaps in grids (`--spacing-gap-xs`, `--spacing-gap-sm`, `--spacing-gap-md`, `--spacing-gap-lg`, `--spacing-gap-xl`); Gaps in rows (`--spacing-inline-xs`, `--spacing-inline-sm`, `--spacing-inline-md`, `--spacing-inline-lg`, `--spacing-inline-xl`); Page sections (`--spacing-section-xs`, `--spacing-section-sm`, `--spacing-section-md`, `--spacing-section-lg`, `--spacing-section-xl`); Control and field heights (`--size-control-sm`, `--size-control-md`, `--size-control-lg`, `--size-field-sm`, `--size-field-md`, `--size-field-lg`); Lines (`--border-subtle`, `--border-divider`, `--border-container`, `--border-section`, `--border-strong`); Motion (`--motion-enter-*`, `--motion-exit-*`, `--motion-replace-*`, `--motion-feedback-*`, `--motion-emphasize-*`, `--motion-attention-*`); Content width (`--layout-page-container`, `--layout-content-constrained-max-width`, `--layout-content-reading-max-width`); Dialogs and side sheets (`--layout-overlay-dialog-sm-width`, `--layout-overlay-dialog-md-width`, `--layout-overlay-dialog-lg-width`, `--layout-overlay-sheet-width`, `--layout-overlay-sheet-wide-width`); Control corners (`--shape-control-compact`, `--shape-control-base`, `--shape-control-soft`); Surface corners (`--shape-surface-subtle`, `--shape-surface-base`, `--shape-surface-raised`, `--shape-surface-soft`, `--shape-surface-expressive`); Overlay corners (`--shape-overlay-compact`, `--shape-overlay-base`, `--shape-overlay-soft`, `--shape-overlay-modal`); Planes (`--plane-section`, `--plane-surface`, `--plane-raised`); Icon colours (`--icon-color-default`, `--icon-color-strong`, `--icon-color-subtle`). When you need one of these, ask the user which; if you can't ask, take the middle one and leave a comment `/* design-system: guessed … */`.

### Color

Dark and Light values switch with `data-theme`; the names stay the same. Groups: `bg` backgrounds, `fg` text and icons, `border`, `focus`; then `base` (structure), `intent` (status only), `action` (interactive, by variant and state), `state` (hover, pressed, selected overlays).

**Surfaces with the same colour:** in Dark canvas = section = surface; in Dark raised = elevated; in Light canvas = surface = raised = elevated (`--color-bg-base-*`). Where two are equal, a shape of one on the other shows only by its border: give it `border: var(--border-container) solid var(--color-border-base-subtle)` (or a shadow plane, §3 Elevation), never the fill alone.

### Typography

A text style is `<role>-<size>` with a base and a strong weight. Each is five tokens: `--type-<style>-<base|strong>-<family|weight|size|line-height|letter-spacing>`, e.g. `--type-body-md-base-size`. Set all five together. Sizes step up at the breakpoints by themselves.


Content headings h1–h6 have their own aliases `--type-heading-<n>-<property>` (the level's look): use them for headings in content.

### Spacing

Families: **stack** vertical, between siblings · **inline** horizontal, between siblings · **inset** padding inside a container · **gap** repeated items in grids and lists · **section** between page sections · **container** page and container side padding · **size** control heights and hit targets.

### Layout

Breakpoints (mobile first, `min-width`): SM 320px · MD 600px · LG 1024px · XL 1440px. CSS can't read `var()` in `@media`: write these numbers.

Page grid: `grid-template-columns: repeat(var(--layout-page-columns), minmax(0, 1fr)); column-gap: var(--layout-page-gutter); padding-inline: var(--layout-page-margin);` — Default page-level grid for screens, dashboards, workspaces and settings pages.

### Radius

Shapes by family: `edge` (seams, 0 or nearly), `control` (buttons, inputs), `surface` (cards, panels), `overlay` (menus, dialogs), `rounded` (pills). A component's own token (`--shape-field`, `--shape-button-*`, `--shape-item`) wins over the generic one. A child inside a padded parent takes a smaller radius than the parent.

### Border

Widths by role: `divider` between neighbours, `container` around a group, `section` between major zones, `focus` and `selected` for states only, a component's own (`--border-field`, `--border-button`, `--border-control`) for that component. The colour is a Color border token.

### Elevation

A plane is one recipe: background + shadow + border + z-index together. Shadows never replace a background step or a border.

| Plane (z-index) | Background | Shadow | Border |
|---|---|---|---|
| `--plane-canvas` | `--color-bg-base-canvas` | none | none |
| `--plane-section` | `--color-bg-base-section` | none | none |
| `--plane-surface` | `--color-bg-base-surface` | `--elevation-shadow-1` | `var(--border-container) solid var(--color-border-base-medium)` |
| `--plane-raised` | `--color-bg-base-raised` | `--elevation-shadow-2` | `var(--border-container) solid var(--color-border-base-medium)` |
| `--plane-overlay` | `--color-bg-base-overlay` | none | none |
| `--plane-elevated` | `--color-bg-base-elevated` | `--elevation-shadow-elevated` | `var(--border-container) solid var(--color-border-base-medium)` |
| `--plane-notification` | `--color-bg-base-elevated` | `--elevation-shadow-notification` | `var(--border-container) solid var(--color-border-base-medium)` |

### Motion

Groups: Timing (waits, not motion).

Use the tokens of one intent together: `transition: opacity var(--motion-enter-duration) var(--motion-enter-easing)`. Reduced motion is in the tokens already (shorter, no travel); don't add your own `prefers-reduced-motion`.

### Iconography

An icon takes its size and stroke from its context, `width`/`height: var(--icon-<context>-size)` and `stroke-width: var(--icon-<context>-stroke)`; colour is `currentColor`, set it with a `--icon-color-*` token on the icon or its parent. Icons are decorative (`aria-hidden`): the text next to them, or the `aria-label` of an icon-only button, carries the name.

Each context has `--icon-<context>-{size,stroke}`, and `-gap` (icon to label) or `-target` (hit area) where it applies.

| Context | Size | Use for |
|---|---|---|
| `inline` | 16px | Inside helper and body text: metadata, dates, links |
| `control` | 20px | Buttons, inputs, menu items: the control has the label |
| `action` | 20px · target 48px | Icon-only buttons in toolbars and rows |
| `nav` | 24px · target 48px | Tab bar and nav rail items |
| `status` | 20px | Alerts and validation messages |
| `display` | 32px | Empty states and feature tiles |

| Colour | Use for |
|---|---|
| `--icon-color-default` | Most icons at rest: controls, inputs, toolbars |
| `--icon-color-strong` | Icons that carry the same weight as primary text |
| `--icon-color-subtle` | Supporting icons: inline metadata, navigation at rest, empty states |
| `--icon-color-disabled` | Inactive controls — exempt from contrast (WCAG 1.4.11) |
| `--icon-color-inverse` | Icons on inverse surfaces (tooltips, snackbars) |
| `--icon-color-on-color` | Icons on strong fills that take light content |
| `--icon-color-on-tint` | Icons on strong fills that take dark content |
| `--icon-color-accent` | Selected and brand-emphasis icons |
| `--icon-color-positive` | Success status |
| `--icon-color-warning` | Warning status |
| `--icon-color-negative` | Error status and destructive actions |
| `--icon-color-info` | Informational status |

The system's icons (58, lucide): `home` `search` `bell` `settings` `user` `users` `plus` `minus` `close` `check` `chevron-down` `chevron-up` `chevron-left` `chevron-right` `arrow-left` `arrow-right` `menu` `more` `edit` `trash` `copy` `download` `upload` `share` `filter` `calendar` `clock` `mail` `lock` `eye` `eye-off` `heart` `star` `bookmark` `folder` `file` `image` `link` `external-link` `info` `alert-triangle` `alert-circle` `check-circle` `help` `refresh` `logout` `inbox` `archive` `send` `message` `sun` `moon` `play` `pause` `grid` `list` `tag` `chart`. Use only these.

**Icon files** come with this file in `icons/`: `sprite.svg` (one `<symbol>` per name above, Lucide, geometry only), `icons.json` (each name → the Lucide glyph and its `lucide-react` import) and `LICENSE.txt`. Copy `sprite.svg` to `public/icons/` and draw `<svg class="icon" aria-hidden="true"><use href="/icons/sprite.svg#close"/></svg>` with `.icon { width: var(--icon-control-size); height: var(--icon-control-size); fill: none; stroke: currentColor; stroke-width: var(--icon-control-stroke); stroke-linecap: round; stroke-linejoin: round; }` (another context: its own `--icon-<context>-*`). Or install `lucide-react` and import exactly the name icons.json gives (`close` → `X`); never guess one.

## 4. Text on backgrounds, and the focus ring

Text/background pairs that pass contrast (WCAG 1.4.3, 4.5:1, in Dark and in Light). Put text only on a background it is listed with; anything else is unchecked, buttons you build included.

| Background | Text that passes on it |
|---|---|
| `--color-bg-base-{canvas,surface}` | `--color-fg-action-{accent,negative,neutral,positive,warning}-default`, `--color-fg-action-{accent,negative,positive,warning}-ghost`, `--color-fg-base-{primary,secondary,tertiary}`, `--color-fg-intent-{accent,info,negative,positive,warning}`, `--color-fg-link-{default,visited}` |
| `--color-bg-base-{section,raised,elevated}` | `--color-fg-base-{primary,secondary,tertiary}`, `--color-fg-intent-{accent,info,negative,positive,warning}`, `--color-fg-link-{default,visited}` |
| `--color-bg-base-inverse` | `--color-fg-base-inverse` |
| `--color-bg-category-1` | `--color-fg-category-1` |
| `--color-bg-category-2` | `--color-fg-category-2` |
| `--color-bg-category-3` | `--color-fg-category-3` |
| `--color-bg-category-4` | `--color-fg-category-4` |
| `--color-bg-category-5` | `--color-fg-category-5` |
| `--color-bg-category-6` | `--color-fg-category-6` |
| `--color-bg-category-7` | `--color-fg-category-7` |
| `--color-bg-category-8` | `--color-fg-category-8` |
| `--color-bg-intent-{accent,positive,negative,info}-strong` | `--color-fg-base-on-color` |
| `--color-bg-intent-accent-subtle` | `--color-fg-intent-accent` |
| `--color-bg-intent-positive-subtle` | `--color-fg-intent-positive` |
| `--color-bg-intent-warning-strong` | `--color-fg-base-on-tint` |
| `--color-bg-intent-warning-subtle` | `--color-fg-intent-warning` |
| `--color-bg-intent-negative-subtle` | `--color-fg-intent-negative` |
| `--color-bg-intent-info-subtle` | `--color-fg-intent-info` |
| `--color-bg-field-default`, `--color-bg-table-stripe` | `--color-fg-base-primary` |
| `--color-bg-table-header` | `--color-fg-base-secondary` |
| `--color-bg-action-{accent,positive,negative}-primary-{default,fill}` | `--color-fg-action-<intent>-on-color`, `--color-fg-action-<intent>-primary` |
| `--color-bg-action-{accent,positive,warning,negative}-secondary-{hover,pressed,default}`, `--color-bg-action-neutral-ghost-{hover,pressed}` | `--color-fg-action-<intent>-default` |
| `--color-bg-action-{accent,positive,warning,negative}-ghost-{hover,pressed}` | `--color-fg-action-<intent>-default`, `--color-fg-action-<intent>-ghost` |
| `--color-bg-action-warning-primary-{default,fill}` | `--color-fg-action-<intent>-on-tint` |
| `--color-bg-action-{accent,positive,warning,negative}-ghost-default` | `--color-fg-action-<intent>-ghost` |

Buttons you build: `<intent>` in the text token is the fill's own (on `--color-bg-action-negative-primary-default`, `--color-fg-action-negative-on-color`).

**Focus ring** for anything interactive you build yourself:

```css
.control:focus-visible {
  outline: var(--border-focus) solid var(--color-focus-default);
  outline-offset: var(--border-focus-offset);
  box-shadow: 0 0 0 var(--border-focus-offset) var(--color-focus-inner);
}
/* inside a tight container (a list row, a table cell, a segmented control, a parent with overflow: hidden):
   the same two tones mirrored inside the edge — the ring at the edge, the inner band inside it — so it is never clipped
   and never touches a neighbour. It reaches the same border.focus + border.focus-offset, inward. */
.row:focus-visible {
  outline: var(--border-focus) solid var(--color-focus-default);
  outline-offset: calc(-1 * var(--border-focus));
  box-shadow: inset 0 0 0 calc(var(--border-focus) + var(--border-focus-offset)) var(--color-focus-inner);
}
```

## 5. Do / Avoid

**Color**

- Avoid `on-color` on a tint-strong fill (warning) → Use `--color-fg-base-on-tint` there
- Avoid `focus.default` on strong fills or inverse surfaces → `--color-focus-inverse` on inverse surfaces and fills with light text, `--color-focus-on-tint` on fills with dark text (warning)
- Avoid intent borders for neutral layout → Base borders for structure; intent borders only for status

**Typography**

- Avoid per-component `@media` font-size overrides → Let the scale layer handle breakpoints
- Avoid body tokens on buttons, tabs, form labels → Use label tokens for controls
- Avoid headline or display inside cards and panels → Use title tokens for component headings

**Spacing**

- Avoid stack tokens for horizontal rows (or Inline for vertical stacks) → Inline for rows, Stack for vertical flow
- Avoid gap for unique content hierarchy → Stack or Section
- Avoid inset between siblings → Gap, Stack or Inline

**Layout**

- Avoid `padding: 16px`, `max-width: 1200px` in layout code → `padding-inline: var(--layout-page-margin)`, `max-width: var(--layout-page-container)`
- Avoid `@media (min-width: var(--layout-breakpoint-md))` → Write the threshold: `@media (min-width: 600px)`
- Avoid `max-width` breakpoints mixed with `min-width` → Mobile-first `min-width` only

**Radius**

- Avoid the parent’s radius copied onto an inset child → parent − inset, rounded down to a scale value
- Avoid rounded corners on shared seams → 0 on every edge that touches another shape
- Avoid radius changes on hover / focus / pressed → The same token in every state

**Border**

- Avoid `border.container` between siblings, `border.divider` around a group → Divider between neighbours, container around a group
- Avoid `border.focus` or `border.selected` on static elements → State roles only on interactive elements
- Avoid focus ring as `border` (shifts layout) → `outline: var(--border-focus) solid var(--color-focus-default); outline-offset: var(--border-focus-offset)`

**Elevation**

- Avoid `box-shadow` on the overlay / scrim → The overlay is a fill from the Color layer, never a shadow
- Avoid `plane.elevated` without the overlay for blocking dialogs → Overlay + Elevated together, and they collapse together
- Avoid only one of shadow/3 and shadow/4 on Elevated → `box-shadow: var(--elevation-shadow-3), var(--elevation-shadow-4)` (four layers)

**Motion**

- Avoid enter duration with exit easing → All three tokens from one intent
- Avoid `translateY(var(--motion-feedback-distance))` → Feedback stays in place: opacity or a subtle scale
- Avoid linear easing on a transition → Linear is for loading and other continuous motion only

**Iconography**

- Avoid `fill="#333"` inside the SVG → `currentColor`, coloured by `--icon-color-*`
- Avoid `<svg>` with a `<title>` beside a text label → `aria-hidden="true"`; the label speaks
- Avoid icon-only button without a name → `aria-label` on the button, icon `aria-hidden`

## 6. Open warnings

The system had these when it was exported. Work around them; don't copy the problem into new UI.

- **Warning · Color:** Surfaces don’t step up. Dark. On a dark page a card only shows when each layer is lighter than the one below.
- **Warning · Elevation:** Surfaces don’t step up. Dark. On a dark page a card only shows when each layer is lighter than the one below.

<!-- mark: 067ff8dc3702 -->
