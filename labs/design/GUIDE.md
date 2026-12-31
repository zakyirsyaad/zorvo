# The default look, and how free you are with it

This is a starting point, not a rulebook. It gives a site its colours, type, shapes and movement without anyone having to decide them. **What the user asks for comes first, then what suits this site, then these defaults.** Any part can be changed, mixed, replaced or left out: layout, colours, fonts, shapes, movement, libraries. There is nothing to ask permission for.

What you have no reason to change, leave as it is here. That is what makes the user's sites feel related, even when each has its own idea. Tokens alone don't do that; most of it sits in the shapes of `patterns.css` and the movement of `motion.css`.

`AGENTS.md`, `token-usage.md` and the check script came out of an export and sound strict ("only", "never", "always"). Read that as "by default". A value, colour, font or layout of the site's own is fine when it is chosen on purpose: put it in the site's own CSS file, or in `overrides/tokens.css` when the whole site should change.

Read in this order: `CREATIVE.md` for a new page, this file, then `AGENTS.md` (token rules), then `token-usage.md` (which token where; it settles what `AGENTS.md` calls undecided). Look token names up in `TOKENS.md`.

"Zaky Design" in those files is the name of the system, not of the site you are building. Where this file and `AGENTS.md` differ, go by this file:

- Theme: `light` on `<html>`, not `dark`.
- Six stylesheets, not two (see Frameworks for the order).
- The check script does not have to pass. It shows where a page leaves the defaults.
- `--color-fg-base-primary` and `--color-fg-base-secondary` are allowed on `sky`, `dusk`, `tile--1`, `tile--4` and `tile--6`: measured at 8.4:1 or more in both themes.
- A `prefers-reduced-motion` query of your own is right for a loop or for long travel, which the tokens cannot switch off.

## The handwriting

This is what makes sites look related, whatever their composition. Keep most of it unless the idea needs otherwise:

- **Type**: Inter, large headings set tight (`t-display-lg strong`, `t-headline-lg strong`), short text below.
- **Near-black text and one main action**, white or grey for the rest. Colour comes in fields, light or objects, not in the buttons.
- **Room** between parts instead of lines or alternating backgrounds.
- **Crisp corners, thin lines, quiet shadows**, and movement that enters quickly and settles.
- Light by default (`data-theme="light"` on `<html>`), with `data-theme="dark"` on objects or whole scenes that want it.

## The composition is new every time

There is no default page, no default navigation and no default footer. `CREATIVE.md` says how to get from a short request to an idea and from the idea to the screens; do that first, and write `CONCEPT.md`. `sections.html` in this folder shows the markup of the patterns below, one after the other. It is a parts catalogue: a page in that order, with those parts, is the sample and not a design.

## Patterns (`patterns.css`)

| Class | Use |
|---|---|
| `topbar` > `notch notch--flared` | One possible header, the black notch of the sample page; not the standard one. From 600px it floats over the page, so a first section without `hero` needs its own space at the top |
| `hero sky` > `wrap` > `lead` | First section: heading, text, `actions` |
| `lead` | Centred heading block of any section; the next element gets its space from it |
| `screen` > `notch panel` > `panel-body` | The product at work: `asked`, `answer`, `rows` |
| `ask input`, `chips chips--center` | A field and example buttons under the screen; the chosen one has `aria-pressed="true"` |
| `tiles` > `tile tile--1/4/6`, `tile--wide` | Main points. Unequal widths, each with an `inset-card` that shows an example |
| `lines` | Short example sentences, large, between hairlines |
| `facts` (`dl`) | Names and values: options, specifications, opening hours, address, prices |
| `edge` > `lead`, `side side--left/right` | Panels that slide in from the sides. Each needs an `id`, `inert`, a button with `aria-controls` and `aria-expanded`, and a `[data-shut]` button |
| `night` > `lead`, `card` | The one thing the visitor must know before they act: a promise, a limit, a rule |
| `closing dusk lead` | Last call to action |
| `foot` | One possible footer, plain, with the theme switch; not the standard one |

Take the few that serve the idea and invent the rest in the site's own CSS file.

Components (`components.css`): `btn` with `btn--primary`, `btn--ghost`, `btn--sm`, `btn--lg`, `btn--icon`, `i-negative`; `field`, `input`, `choice`, `segmented`, `tabs`, `slider`; `badge`, `banner`, `card`, `table-wrap`, `menu`, `dialog`, `sheet`, `toast`, `tip`; `progress`, `spinner`, `skeleton`, `empty`; `spread`, `actions`. Text: `t-display-lg` to `t-caption-sm`, `secondary`, `tertiary`.

App screens (dashboard, settings, forms) use the components and `ui.js` (toasts, menus, dialogs, tabs), without `hero`, `sky`, `dusk` or `closing`. `ui.js` needs `<div id="menu" class="menu" role="menu" popover></div>` for menus and `<div id="toasts" class="toasts" role="status"></div>` for toasts.

## Movement

| What | How | From |
|---|---|---|
| Page opens | `hero` rises in order, a `topbar` notch drops | `motion.css`, by itself |
| Scrolling | Each part rises once, about 600ms; parts in a row follow each other | `motion.js`; add `data-reveal` to a part it does not know |
| Button pressed | Shrinks to 0.97 | `motion.css` |
| Box changes size | `Site.resize(box, () => { change })` | `site.js` |
| Content appears or leaves | `Site.enter(node)`, `await Site.leave(node).finished` | `site.js` |
| Text is typed | `await Site.type(node, text)` | `site.js` |
| A part acts out its point on arrival | `Site.onArrive(node, act)`, before `motion.js` loads | `site.js` |
| Theme changes | Page fades | `site.js`, by itself |

- `Site.motion('enter')` gives a duration, curve and distance that match the rest. Use other values when the effect wants them.
- By default movement plays once and is short. Loops, long scenes, parallax and playful effects are welcome when the site calls for them; give one that keeps moving a way to pause.
- To take over a part yourself, put `data-free` on it: the kit then leaves it, and everything in it, alone. On `<html>` it switches all of the kit's page movement off.
- Tell screen readers about changes with `Site.say(text)`.

Script order: `site.js`, the page's own scripts, `motion.js` last.

**GSAP and Motion** (motion.dev) are there to be used, with every feature they have, alone or together. `LIBRARIES.md` lists what is possible and how it fits in.

## Another brand colour

Change only `--color-brand-50` to `--color-brand-1000` in `overrides/tokens.css`, for the whole scale, and keep the relative luminance of every step: contrast depends on it. Shapes, type and movement stay. Other colours can change just as freely; check the contrast of text afterwards.

## Frameworks

Keep `design/` as it is and import the six stylesheets in this order: `fonts`, `tokens`, `overrides/tokens`, `components`, `patterns`, `motion`. Use the same class names in components. Load `site.js` and `motion.js` in the browser after the page is there, and call `Site.reveal()` after adding sections. With Tailwind, follow `AGENTS.md` §2.8.

## Content

Write for this site, in the language the user writes in. Replace every `[…]` from the starter. Name, prices, address and hours you don't have are samples, marked as such. Customers, quotes, ratings, awards and statistics are never invented: leave those out. Without a logo, the name in `t-title-sm` is the brand.

## Before you say it is done

These are about the site working, whatever it looks like:

0. The five tests at the end of `CREATIVE.md` pass.
1. No `[…]` is left in the page, and every button and link does something.
2. Looked at 375 and 1280 wide, in each theme it offers, scrolled to the end: nothing is cut off, text is readable.
3. Tab reaches every control, and with reduced motion on all content is still there.

`node design/dss-check.mjs <files>` lists where a page leaves the default values. It is a report, not a gate: fix what was an accident, keep what was a choice.
