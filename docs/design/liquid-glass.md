# Liquid Glass

Wallie's interface follows [Liquid Glass UI](https://liquidglass.onemorethink.dev/docs): a plain
white page, quiet panels on it, and glass for the controls and whatever floats. The tokens
are in `src/app/globals.css`, the glass is behind `src/components/ui/glass.tsx`, and the kit's own
source is in `src/components/liquid-glass`.

## Three layers

| Layer | What it is                                                                                                 | How to use it                                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Page  | The plain `--page` colour: white in the light theme, near-black in the dark one                            | `bg-page`. Do not tint it or paint a gradient behind the app.                                                                                  |
| Panel | A plain element with `--panel-fill`, `--panel-edge`, a lit upper edge (`--panel-rim`) and `--shadow-panel` | `.ui-sheet`. Inside another sheet it becomes a well without a shadow. It clips, so where clipping would hurt use `rounded-panel bg-panel` etc. |
| Glass | A control or a floating overlay, drawn by WebGL2 on top of a complete CSS look                             | `Button`, `ButtonLink`, `ButtonAnchor`, or `GlassFill`. In CSS: `--glass-fill`, `--glass-edge`, `--glass-filter`.                              |

Panels stay plain because the kit asks for it: glass around long text or a form lets the page show
through what people are reading, and glass on a flat background has nothing to bend. Do not wrap a
page, list or sidebar in glass.

Neutrals are one warm ramp. The primary action is ink (`--ink`, `--ink-hover`, `--on-ink`); indigo
`accent` is for links, focus and selection. Interaction fills (`--control-hover`, `--control-muted`)
say what state a control is in, never how high it stands. Only floating overlays cast
`--shadow-elevated`.

## Radii and gaps

| Token             | Size | Use                                                                       |
| ----------------- | ---- | ------------------------------------------------------------------------- |
| `rounded-content` | 12px | Wells, rows and code blocks inside a panel                                |
| `rounded-panel`   | 20px | Panels                                                                    |
| `rounded-overlay` | 24px | Dialogs, sheets and other floating surfaces                               |
| `rounded-control` | 22px | Buttons: a pill up to 44px tall, a rounded rectangle when the label wraps |
| `rounded-full`    | —    | Chips, tabs, avatars, dots and status pills                               |

A nested corner is never rounder than the one around it, and nothing square may reach into a rounded
corner. Keep separate glass buttons at least 8px apart. The kit can melt close neighbours into one
body; `glass-kit.ts` turns that off, because a sticky bar's buttons would melt into the ones scrolling
under it.

## How the glass is drawn

`GlassFill` renders nothing on the server or on the first paint. After hydration it fetches the engine
when the browser is idle, so glass adds nothing to first-load JavaScript or to server-rendered markup.
When the first frame is ready the kit sets `data-glass-ready` on the host, whose own background,
border and shadow then become transparent.

The CSS look is therefore not a loading state. It is permanent without WebGL2 or a GPU, in forced colours, with
`prefers-reduced-transparency`, and in tests. Every glass element must be finished without the engine.

Things to know about what the engine sees:

- It paints its own picture of the page: background colours, gradients, images, text and inline SVG.
  It cannot see `::before`, `::after`, shadows, conic gradients, rotation or filters. Colour that glass
  should bend goes in the `background` of a real element, and a glass host is never rotated.
- It paints `position: fixed` and `sticky` elements last, so a fixed element with an opaque background
  hides everything else from the glass.
- Clear glass that stays still while the page scrolls under it takes a new picture on every frame. The
  landing and docs headers are frosted with `backdrop-filter` instead: it looks the same, and the
  browser does it off the main thread.
  Neutral buttons in the shell header and in pinned bars keep the CSS look for the same reason
  (`PINNED` in `glass.tsx`). Mark another bar that the page scrolls under `data-glass-pinned`.

## Contrast

Text keeps WCAG AA contrast (4.5:1, or 3:1 for large text) in both themes, before and after the glass
draws. `src/app/theme-accessibility.test.ts` checks the token pairs. Check by hand what a test cannot
see: text on glass over a picture. Use `text-foreground`, not
`text-muted`, on glass over saturated colour.

Edges follow the same rule. Panel and glass edges are decorative and quiet; a text field is identified
by `border-border-control`, which holds 3:1 (see
[Borders](accessibility-primitives.md#borders)).

## Adding a glass control

1. If it is a button or looks like one, use `Button` (acts), `ButtonLink` (navigates in the app) or
   `ButtonAnchor` (leaves or downloads) from `src/components/ui/button.tsx` with `ui-button`,
   `ui-button-primary` or `ui-button-danger`. Coloured buttons become tinted glass and neutral ones
   clear glass. `bg-transparent` opts a quiet text action out.
2. Otherwise style the element completely in CSS first, with the `--glass-*` tokens if it floats.
3. Put `<GlassFill />` as its **first** child, and give the element `position: relative` or another
   positioned value. Pass `GlassLayer` props to choose the glass:
   `<GlassFill material="clear" surface="frosted" swell={false} />` is a still, frosted card.
4. Do not fade a glass element with an opacity utility. The shared button classes handle `disabled`.
5. Leave behaviour alone. Focus, keyboard and ARIA belong to the element; the glass is decoration.
6. Look at it in both themes, on a phone, and without WebGL2.

Dense rows and icon buttons stay CSS-only: dozens of small canvases cost more than they show. A neutral
button in a list item or table row (`ROW` in `glass.tsx`) keeps the CSS look by itself, because every
piece of clear glass takes its own picture of the page when it scrolls into view.

Neutral buttons in a dialog, sheet or toast (`FLOATING` in `glass.tsx`) keep the CSS look too. Clear
glass there pictures the page and not the dialog, so a dark button of the page would show through
under the label.

The landing page's example factory card is the one glass card. It sits over a wallpaper made for it,
which is the case the kit recommends a card for.

## What we do not use from the kit

`src/components/liquid-glass` holds the engine, `GlassLayer`, `GlassLens` and `GlassCard`, copied
verbatim (see its README; do not edit it). The kit's ready-made Dialog, Menu, Select, Tabs, Switch,
Checkbox and Toast are not here. They need the beta `@ui-sdk/*` packages, and Wallie's own primitives
already carry tested focus, dismissal, typeahead and live-region behaviour, so those keep their
behaviour and take the look. The kit's Badge, whose text scrolls through the glass, Slide to confirm
and Tab Bar have no counterpart in the product.
