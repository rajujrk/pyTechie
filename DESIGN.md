---
name: PyTechie
description: The islands world of the PyTechie IDE, set for reading in its documentation site.
colors:
  ground: "#0e1014"
  panel: "#161920"
  panel-raised: "#1b1f27"
  elevated: "#222733"
  editor-well: "#12151b"
  hairline: "#262b36"
  hairline-strong: "#343a48"
  hairline-hover: "#4a5164"
  heading: "#eef0f3"
  text: "#d7dae0"
  text-dim: "#a1a8b6"
  text-faint: "#818a9d"
  wayfinding-teal: "#3dd6b5"
  wayfinding-teal-hover: "#5ee3c6"
  teal-ink: "#06231d"
  reference-violet: "#8b7cf6"
  warn-amber: "#e9b44c"
  info-blue: "#5aa7ff"
  danger-red: "#f0616d"
  syntax-keyword: "#b5a8ff"
  syntax-string: "#7fe3c9"
  syntax-function: "#8fc3ff"
typography:
  display:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "clamp(2.3rem, 4vw, 3.25rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "clamp(2.1rem, 3.6vw, 2.8rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "27px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  section-title:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  subhead:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title-small:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "16.5px"
    fontWeight: 400
    lineHeight: 1.7
  ui:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    lineHeight: 1.5
  ui-small:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.5
  lede:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Onest, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
  mono-mark:
    fontFamily: "Fragment Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "11.5px"
    fontWeight: 400
    letterSpacing: "0.06em"
  code:
    fontFamily: "Fragment Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.65
rounded:
  inline: "5px"
  keycap: "6px"
  control-sm: "8px"
  control: "11px"
  well: "12px"
  plate: "14px"
  island: "16px"
  pill: "99px"
spacing:
  hair: "4px"
  tight: "8px"
  snug: "12px"
  base: "16px"
  roomy: "20px"
  gutter: "32px"
  section: "48px"
components:
  button-primary:
    backgroundColor: "{colors.wayfinding-teal}"
    textColor: "{colors.teal-ink}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "42px"
  button-primary-hover:
    backgroundColor: "{colors.wayfinding-teal-hover}"
  button-secondary:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "42px"
  button-secondary-hover:
    backgroundColor: "{colors.panel-raised}"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "34px"
  chip-pressed:
    backgroundColor: "{colors.wayfinding-teal}"
    textColor: "{colors.teal-ink}"
  keycap:
    backgroundColor: "{colors.panel-raised}"
    textColor: "{colors.text}"
    typography: "{typography.mono-mark}"
    rounded: "{rounded.keycap}"
    padding: "0 0.42em"
  field:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0 14px"
    height: "44px"
  plate:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.plate}"
    padding: "14px 16px 16px"
  island-card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.island}"
    padding: "20px"
  nav-link:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.control-sm}"
    padding: "7px 11px"
  nav-link-current:
    backgroundColor: "{colors.panel-raised}"
    textColor: "{colors.heading}"
  code-block:
    backgroundColor: "{colors.editor-well}"
    textColor: "#cfd3da"
    typography: "{typography.code}"
    rounded: "{rounded.well}"
    padding: "16px 18px"
---

# Design System: PyTechie

## Overview

**Creative North Star: "The Field Guide in the Workbench"**

PyTechie's world is the IDE's own: islands. Bordered panels float a step above a near-black ground, separated by hairlines rather than shadows, with one cool teal that tells you where you are and where to go next. The documentation site is the first surface recorded here, and it carries the app's world into a Read mode: the same ground, panels, hairlines and teal, with a larger, warmer reading face and generous line height so long pages stay comfortable.

The docs read as a field guide. Modules are numbered plates (a real screenshot of the running app, the module name, one line of purpose, its shortcut, a way in); the tutorial is a numbered trail; references are tables and tool cards in the same islands. Density is moderate: tight inside components (8 to 16px), open between sections (48px and more). Everything visible is the product itself; the only imagery is real end-to-end screenshots, set in an editor-coloured well.

The app UI (src/renderer/src/styles.css) shares the ground, panel, hairline, accent, status and gradient values exactly. It differs in scale and type: the app runs at 13px system UI with 6/10px radii; the docs run at 16.5px Onest with larger, softer radii, and lift the dim and faint text values for reading contrast.

**Key Characteristics:**
- Dark-first islands: bordered panels on a near-black ground, depth by tone and hairline.
- Teal is wayfinding only: links, the active place, the primary action, the start of a trail.
- Violet marks reference: plate numbers, reference-shelf icons, no-screenshot glyphs.
- Mono is reserved for marks a user would type or index: keycaps, plate numbers, step numbers, counts, code.
- Real screenshots are the only pictures.

## Colors

A cool near-black neutral ladder with two restrained accents, one for going and one for finding.

### Primary
- **Wayfinding Teal** (wayfinding-teal): link text, the current table-of-contents entry, the pressed area chip, the primary button, step numbers, the "start here" trail card, focus rings, caret and selection tint. Hover lifts to Teal Lit (wayfinding-teal-hover). Text placed on teal is always Teal Ink (teal-ink), never white.

### Secondary
- **Reference Violet** (reference-violet): plate numbers ("PL. 07"), reference-shelf icons, the glyph on plates without a screenshot, plugin-API search results. It labels; it never acts.

### Tertiary
- **Status hues**: Warn Amber (warn-amber) for warning notes, required-parameter pills and command search results; Info Blue (info-blue) for default notes and MCP results; Danger Red (danger-red) shared with the app for destructive states. Each appears as text or a 35 to 45% alpha border over an 8% alpha fill, never as a solid slab.
- **Syntax hues**: Syntax Violet (syntax-keyword) for keywords, Syntax Teal (syntax-string) for strings, Syntax Blue (syntax-function) for functions and calls. Light tints of the two accents plus info blue, used only inside code blocks; comments use #7c8497 italic and the shell prompt uses Wayfinding Teal.

### Neutral
- **Ground** (ground): page background, top bar at 96% opacity, mobile menu sheet.
- **Panel** (panel): the island surface for cards, plates, fields, buttons, table headers, dialogs.
- **Panel Raised** (panel-raised): hover fill, current nav item, inline code, keycaps, trail steps.
- **Elevated** (elevated): the highest tonal step; trail step hover, the active search tab.
- **Editor Well** (editor-well): code blocks and every screenshot well, so screenshots sit in the colour of the app's editor.
- **Hairline / Hairline Strong / Hairline Hover** (hairline, hairline-strong, hairline-hover): resting borders and dividers; control borders and keycaps; control hover borders.
- **Heading** (heading): headings, strong text, the current nav item.
- **Text / Dim / Faint** (text, text-dim, text-faint): body; secondary copy and nav; list markers, placeholders, idle sidebar numbers.

### Named Rules
**The Teal Means Here Rule.** Teal marks the reader's position or next move: link, current item, pressed filter, primary action, focus. A decorative teal fill or heading is off-system.

**The Two Accent Rule.** Teal acts, violet labels. Don't swap them, and don't add a third brand hue; status hues stay inside notes, pills and search kinds.

**The Pt Tile Rule.** The teal-to-violet gradient (135deg) appears only on the Pt brand tile. Nowhere else.

## Typography

**Display Font:** Onest (variable 100 to 900, self-hosted), with -apple-system / Segoe UI fallback
**Body Font:** Onest
**Label/Mono Font:** Fragment Mono 400 (self-hosted), with ui-monospace / SF Mono / Menlo fallback

**Character:** Onest is a friendly, slightly geometric grotesque that keeps long reading pages soft without going generic; Fragment Mono is a narrow, even mono that makes keycaps and plate numbers feel like real labels on real hardware.

### Hierarchy
- **Display** (700, clamp(2.3rem, 4vw, 3.25rem), 1.15, -0.035em): the home page H1 only.
- **Headline** (700, clamp(2.1rem, 3.6vw, 2.8rem), 1.15, -0.03em): documentation page H1.
- **Title** (700, 27px, -0.02em): prose H2, atlas and shelf heads, feature area titles. One size for every section heading.
- **Section Title** (700, 22px, -0.02em): module heads in the features catalogue, area heads in the atlas.
- **Subhead** (700, 19px, 1.2, -0.02em): prose H3.
- **Title Small** (700, 17px, -0.01em): plate names, trail head, card titles.
- **Body** (400, 16.5px, 1.7): all reading copy; prose capped at 72ch.
- **UI** (500, 15px, 1.5): control text and secondary copy beside controls (buttons run it at 600, fields at 15.5px).
- **UI Small** (400, 14.5px, 1.5): nav and sidebar links, plate summaries, tables, shelf and card descriptions.
- **Lede** (400, 18px, 1.6, dim): the paragraph under a page H1, capped at 34 to 40em.
- **Label** (600, 13px, dim): sidebar and table-of-contents group heads, table headers. Sentence case.
- **Mono Mark** (400, 11 to 12px, 0.04 to 0.06em tracking): plate numbers, keycaps, step and count numerals, version pill.
- **Code** (400, 13.5px, 1.65; 12.5px under 900px): code blocks. Inline code is 0.88em on Panel Raised.

### Named Rules
**The Typed Things Rule.** Mono is only for what is typed, pressed or indexed: code, keycaps, plate and step numbers, counts, signatures, MCP tool names. Never for headings, labels or prose.

**The Sentence Case Rule.** All labels and heads are sentence case. No uppercase tracked labels, no kickers above headings.

## Layout

A centred 1240px frame (max) with a 32px gutter that drops to 16px under 900px, beneath a 60px sticky top bar. The home page opens on a two-column intro (0.92fr text, 1.18fr trail card, 48px gap), then the atlas: area chips and auto-fill plate grids (minimum 264px, 20px gap) where rows are fitted per area from the live column count: plates span two columns to fill the last row, and every shot in a row shares one height (column width × 940/1500). Documentation pages use a three-column grid: 236px sticky sidebar, fluid content, 210px sticky table of contents, 48px gaps. The TOC drops at 1240px; under 900px the grid becomes one column, the sidebar collapses behind a toggle and the nav becomes a sheet under the top bar.

Rhythm: 8 and 12px inside components, 16 to 22px padding inside islands, 2.4em above prose H2, 3em between tutorial steps, 52 to 64px between home sections. Breakpoints observed: 1240, 1040, 900, 720 (the trail card drops to two columns), 560px.

## Elevation & Depth

Hybrid, flat by default. Depth comes from the tonal ladder (ground, panel, panel raised, elevated) and hairline borders. One shadow exists, and it means "this lifted off the ground": floating cards, hovered plates, screenshot figures, dialogs.

### Shadow Vocabulary
- **Lift** (`box-shadow: 0 10px 24px rgba(0,0,0,.42), 0 1px 3px rgba(0,0,0,.35)`): the trail card, plate hover, screenshot figures, lightbox and search dialogs.
- **Tile** (`box-shadow: 0 2px 6px rgba(0,0,0,.45)`): the Pt brand tile only.
- **Inset ring** (`box-shadow: inset 0 0 0 1px`): current nav item (hairline strong), start trail step (teal), selected search result (teal 35%). A ring, not a shadow.

### Named Rules
**The Island Rule.** Every surface is a bordered island: 1px hairline, tonal fill, rounded corners. Plates and cards rest flat; Lift arrives on hover or when a layer floats above the page.

## Shapes

Softly rounded rectangles in a nested ladder: the larger the container, the larger the radius. Inline code 5px; keycaps 6px; small controls, nav items, icon buttons and the Pt tile 8px; buttons, fields and trail steps 11px; code wells, notes, tables 12px; plates and tool cards 14px; islands and dialogs 16px; chips, pills and the progress bar fully round. Borders are always 1px, except the keycap's 2px bottom edge. Screenshots are clipped inside their container's radius, never floating loose.

## Components

### Buttons
Calm and solid, sized for reading pages, not toolbars.
- **Shape:** gently rounded (11px), 42px tall, 600 weight 15px, optional 17px stroke icon.
- **Primary:** Wayfinding Teal fill, Teal Ink text; hover to Teal Lit.
- **Secondary:** Panel fill, Hairline Strong border, Text; hover to Panel Raised with Hairline Hover border.
- **Press:** translates down 1px on the house ease.
- **Icon button:** 36px square, transparent until hover (Panel Raised, hairline border), 8px radius.

### Chips
- **Style:** pill (99px), 34px tall, Hairline Strong border, transparent, dim text; a mono count follows the label at 75% opacity.
- **State:** pressed fills Wayfinding Teal with Teal Ink text. Chips are filters, single select.

### Cards / Containers
- **Corner Style:** 14px (plates, tool cards) or 16px (trail card, shelf, dialogs).
- **Background:** Panel; inner steps on Panel Raised.
- **Shadow Strategy:** flat at rest, Lift on hover or float (see Elevation).
- **Border:** 1px Hairline; Hairline Strong on hover.
- **Internal Padding:** 14 to 22px.

### Inputs / Fields
- **Style:** 44px row, Panel fill, Hairline Strong border, 11px radius, leading 17px icon, 500 weight 15.5px input, Faint placeholder.
- **Focus:** the whole field's border turns Wayfinding Teal (focus-within); no glow.

### Navigation
- **Top bar:** sticky, 60px, ground at 96%, hairline bottom. Brand (Pt tile, "PyTechie Docs", mono version pill), six text links (500, 14.5px, dim, 8px radius), search trigger with ⇧⇧ keycaps pushed right.
- **States:** hover fills Panel Raised; current page fills Panel Raised with Heading text and an inset Hairline Strong ring.
- **Sidebar:** 14.5px dim links with mono step numbers; active on Panel Raised. **TOC:** 1px left rule, active turns teal.
- **Mobile:** under 900px links stack in a sheet, the search trigger collapses to its icon.

### Keycap (signature)
Every shortcut renders as a physical key: Panel Raised face, Hairline Strong border with a 2px bottom edge, 6px radius, Fragment Mono 12px, minimum 1.75em wide. Modifier keys (⌘ ⌥ ⇧ ⌃ ⏎) are a 12px inline stroke SVG inside the same plain cap, aligned at -0.12em; there is no separate modifier box. Keys in a chord sit 3px apart; alternative chords 6px apart.

### Plate (signature)
A module as a numbered plate: a screenshot well (Editor Well, 1500:940, zoom-in cursor opening the lightbox). Each module carries a focal crop of [left, top, width] that drives the screenshot's transform origin and scale (capped at 1.25 on wide plates), so the well shows the part of the UI the plate is about, not the window's top-left corner, then a body with the name (17px), a violet mono "PL. NN" number on the right, one dim summary line, and a foot with the primary shortcut's keycaps and a teal "Details" link whose arrow slides 3px on hover. Hover lifts the plate 3px with Lift and scales the screenshot 4%. Plates without a screenshot show a violet 44px stroke glyph and the way in. Filtering the atlas re-flows plates through a view transition.

### Trail step
Numbered tutorial steps: a 44px teal square with a mono numeral on the tutorial page; on the home trail card, Panel Raised tiles with a teal mono number, the step name and a dim hint. "Start here" gets teal tint and an inset teal ring; completed steps get teal tint and a 50% teal border; the closing tile is dashed and transparent.

### Notes and code
Notes are 12px wells with a tinted border and 8% fill: info blue by default, teal for tips, amber for warnings, with a 19px stroke icon. Code blocks sit in Editor Well with 12px radius; a copy button fades in on hover (always shown on touch) and turns teal once copied. Syntax uses the three syntax hues (see Colors).

## Do's and Don'ts

### Do:
- **Do** build every surface as an island: 1px Hairline border, Panel fill, radius from the ladder (5 to 16px).
- **Do** reserve Wayfinding Teal for position and action, and put Teal Ink on any teal fill.
- **Do** render every shortcut as a keycap and every module number as a violet mono plate mark.
- **Do** show the product only through real screenshots of the running app, set in the Editor Well.
- **Do** keep reading copy at 16.5px / 1.7 in Onest, capped at 72ch.
- **Do** use the house ease (cubic-bezier(.16, 1, .3, 1)) for lifts, slides and dialog rises, and drop motion under prefers-reduced-motion.

### Don't:
- **Don't** use the teal-to-violet gradient anywhere except the Pt tile.
- **Don't** add uppercase tracked labels or kickers above headings; labels are sentence case.
- **Don't** set headings, labels or prose in Fragment Mono.
- **Don't** add shadows to resting cards or plates; Lift is for hover and floating layers.
- **Don't** introduce a light theme or a third brand accent without a deliberate system change; the world is dark-first.
- **Don't** use mocked, illustrated or stock product imagery, or third-party proprietary names, icons or assets.
