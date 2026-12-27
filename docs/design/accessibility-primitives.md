# Accessible overlay and composite-control primitives

Application code imports these wrappers from `src/components/ui`. Direct `@radix-ui/*` imports are
restricted to that directory by ESLint so focus, portals, dismissal, motion, and styling remain a
design-system responsibility.

| Interaction              | Wallie primitive                     | Use it for                                                                                                                                                                      |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Destructive confirmation | `AlertDialog`                        | An irreversible or high-impact decision that requires an explicit cancel or action. Outside press does not dismiss it.                                                          |
| Non-destructive modal    | `Dialog`                             | Focused forms and tasks that can safely dismiss with Escape or outside press. Set `dismissible={false}` only while dismissal would lose in-flight work.                         |
| Work beside the page     | `Dialog` + `variant="drawer"`        | Writing or triaging while reading what is behind it: review feedback, a thread about the artifact on screen. Not for short forms or confirmations, which stay modal.            |
| Menu actions             | `DropdownMenu`                       | A compact set of actions. Do not use it for choosing a persisted form value.                                                                                                    |
| Selection                | `Select` / `SelectField`             | Choosing one value from a known list, with Arrow keys, Home/End, typeahead, and collision-aware positioning.                                                                    |
| Supplementary help       | `Tooltip`                            | Short, nonessential context that is also revealed on keyboard focus. Keep the trigger independently labelled; never substitute a `title` attribute.                             |
| Asynchronous status      | `useToast` / `useOptionalLiveRegion` | Use a polite toast for routine completion or progress and an assertive toast for a failure that needs immediate attention. Use `announce` when no visible toast is appropriate. |

## Shared behavior

`OverlayProvider` is mounted once in the root layout. It owns `#wallie-overlay-root`, tooltip timing,
the toast viewport, and one polite plus one assertive live region. Every portalled wrapper targets that
root and uses the z-index, geometry, color, and motion tokens in `globals.css`.

Radix modal primitives provide focus trapping, background inerting, scroll locking, Escape behavior,
and focus restoration. Dialog and alert-dialog content require a title at the type boundary; alert
dialogs also require a description. Menus require a content label. `SelectField` requires its visible
label, while the lower-level `SelectTrigger` needs `accessibleLabel` unless `aria-labelledby` names it.

`Dialog` and `AlertDialog` remain modal, except a docked drawer (below). `Select`, `SelectField`, `DropdownMenu`, and `ActionMenu` are
non-modal: their content still portals to `#wallie-overlay-root` (or into an open `[aria-modal="true"]`
dialog), but opening a listbox or menu does not `hideOthers` / `inert` the application tree. `Select`
is a first-party listbox (Radix Select has no `modal` API). `DropdownMenu` defaults to `modal={false}`.

A `SelectField` with more than 100 options mounts only the rows near the visible part of the list and
the active option, and sets `aria-setsize` and `aria-posinset` for the whole list. This needs rows of
one height, so `wrap` lists always mount every option.

### Bottom sheets on phones

Below `sm` (640px), `DialogContent variant="sheet"` and every `AlertDialogContent` dock to the
bottom of the visual viewport (above the on-screen keyboard) as a full-width sheet: decorative grab
handle, fixed title row with a 44px close button, scrollable body, and a sticky `DialogFooter` /
`AlertDialogFooter` whose actions stack full width. Keep the footer's DOM order Cancel first and the
primary or destructive action last: below `sm` the footer is `column-reverse`, so the action is drawn
nearest the thumb with Cancel beneath it, while keyboard order stays Cancel then action, matching the
desktop row. At `sm` and up the sheet is the unchanged centred dialog. The chrome uses the
`ui-dialog-sheet`, `-handle`, `-header`, `-body`, `-footer`, and `-close` classes (exported as
`DIALOG_SHEET_CLASS`); the handle is not draggable. Caller width utilities cannot narrow a phone
sheet. Motion is the shared overlay timing and honors reduced motion.

The visible height and the space the keyboard covers are custom properties
(`--wallie-visual-viewport-height`, `-offset-top` and `-bottom-offset`) that
`src/components/ui/viewport-coordinator.tsx` sets only on the elements that read them. They do not
inherit, because every keyboard or URL-bar step would then restyle the whole page. A new rule that
reads one must add its element to `VISUAL_VIEWPORT_READERS` there; a test names the ones that are
missing.

### Docked drawers

`DialogContent variant="drawer"` is for work a person does while reading the page: from `md` (768px)
up it docks to the inline-end edge as a full-height panel with a fixed title row, a scrolling body,
and a `DialogFooter` that stays in reach. It is the one non-modal dialog. There is no backdrop, focus
trap, scroll lock, or `inert`; the root element carries `data-wallie-drawer-docked` and `body` gives
up `--drawer-inline-size` of inline space, so the page reflows beside the drawer instead of sitting
under it, and toasts move clear of it. Outside presses never dismiss it. Escape closes it only while
focus is inside, so the key still belongs to whatever the reader is using beside it; the close button
always works. Closing returns focus to the opener unless the reader has already moved focus elsewhere
on the page. Workspace shortcuts stay active, because `hasOpenBlockingOverlay` ignores
`[data-wallie-docked-drawer]`.

Below `md` there is no room to dock, so the same content is a `sheet`: modal, and a bottom sheet
below `sm`. `useDialogDrawerDocked()` reports which presentation is live when focus or copy should
differ, as Request changes does by starting on its note when docked and on its title as a sheet.
Choose a drawer only when the page behind is the thing being worked on. A drawer that hides its
opener should mark that region so layout can give the space back, as the session decision column does
with `data-drawer-open`.

The development-only `/dev/ui-primitives` route exercises all seven patterns in light, dark, and a
reduced-motion override. The override exists only for deterministic visual testing; the production
styles also honor `prefers-reduced-motion: reduce`.

## Surfaces and glass

Primitives take their look from the Liquid Glass system: plain panels on a
white page, and glass for controls and floating overlays. [Liquid Glass](liquid-glass.md) has the layers,
radii, gaps, contrast rules and the steps for adding a glass control. The glass is decoration on top of
a complete CSS look, so it never carries behaviour, a name or a state.

## Segmented controls and the glass lens

A segmented control is a `ui-segmented` track of `ui-segment` options. The track's first child is
`GlassLens` with the current `value` (for links, `LinkLens` around the options), and the selected
option holds `<span data-glass-highlight="" />` (for links, `LinkHighlight`). That span is the
selected pill; when `value` changes, a clear lens carries it to the next option.

- The lens never changes semantics. Use `role="radio"` or `role="tab"` where the control already is
  a radio group or tab list; those options can also be dragged. Links keep `aria-current` and toggle
  buttons keep `aria-pressed`; for them the lens only slides.
- A link's lens leaves as soon as the link is followed, because the new page may replace the row.
- With reduced motion, and on keyboard selection, the pill moves at once.
- Put a track that can outgrow its container inside `ui-lens-scroller`.
- Filter bars use `SegmentedControl`; toggles that filter a list use `ui-filter-chip`.

`Switch` is a native checkbox with `role="switch"` and a glass knob. Give it a `<label htmlFor>`.

## View tabs

`ViewTabs` and `ViewTab` (`src/components/ui/view-tabs.tsx`) are a short row of links to page views
that change the URL, such as the Inbox's All, Reviews, and Clarifications. `ViewTabs` is the `<nav>`:
give it an `aria-label` and the current view's `value`. The current view gets `aria-current="page"`.
Pass `count` for a muted tabular count after the label.

The link (`ui-view-tab`) and the visible state (`ui-view-tab-pill`) are separate elements:

- Below `sm` (640px) the link is a 44px tap target, and the selected pill inside it is 32px tall. The
  row has no track there, so the selected view does not crowd it, and it scrolls sideways.
- From `sm` up the row is a segmented track. On a coarse pointer the link still grows to 44px through
  the shared target-size rule.
- The focus ring is drawn on the pill, so a scrolling tab row cannot clip it. In forced colors the
  selected pill keeps a `Highlight` ring.

Do not shrink a view tab by setting a height on the link: the global 44px rule for coarse pointers and
narrow screens sits outside `@layer` and overrides Tailwind height utilities. `/dev/ui-primitives`
shows a view-tab row and a switch.

## Borders

A panel is framed by its fill, its lit upper edge and `--panel-edge`; an overlay by `--glass-edge`.
Neither needs another border. Use `border-border` for dividers inside a panel and `border-border-strong`
for labelled buttons. Group content inside a panel with headings and spacing instead of another
outlined panel.

Text fields and select triggers use `border-border-control`; selects use `border-border-control-hover`
on hover and press. These edges retain at least 3:1 contrast on their sheet, overlay, and hover
surfaces. The pressed select edge also meets that threshold on the muted control fill. Decorative
lines intentionally have lower contrast and must not be the only way to identify an input or state.
Keep accent focus indicators, validation colors, and forced-colors treatments intact. Do not add
per-page opacity overrides to shared field borders.

`/dev/settings` renders the real Workspace area pages and Settings with fixture data for visual review
without a database. Use `?page=general|members|factories|integrations|usage` for a Workspace page,
`?category=personal` for Settings, and `?state=empty`,
`?state=loading`, or `?state=error` for repository and streaming fallback states. Like the other
development fixtures, it is unavailable on production deployments.
