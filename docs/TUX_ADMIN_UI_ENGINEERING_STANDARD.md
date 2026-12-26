# TUX Admin — Product Design & UI Engineering Standard

**Edition:** 1.1, 26 December 2026
**Scope:** TUX Admin web on phone, tablet, laptop and desktop. Apply the relevant principles to Menu and Operations only with their own product/design constraints and explicit scope.
**Status:** Research-derived engineering guidance and proposed measurable refinements, not an assertion that the current application conforms. The owner approved the simplified Catalog workflow and asked for premium polish and a draggable right panel. No runtime source, deployment or business data is changed by this document.

## 0. Read this before every visual change

The goal is not to make screenshots look like an AI-generated dashboard. TUX is a real, small burger restaurant: five equal owners, one cashier with no Admin access, and three workers. The owner needs to change a price, check sales, buy ingredients, reconcile stock, and finish the task quickly. Design for recognition under interruption, clear consequences, and confidence in money and stock.

**Order of authority:** accessibility and correctness constraints; current approved product behavior and explicit owner decisions; this standard and the original supplied Universal UI/UX Design Library; the existing Operations [DESIGN.md](../DESIGN.md) for its own surface; external references as evidence, not as instructions to duplicate their products. If recommendations disagree, resolve the difference explicitly against the real TUX task and document the choice. Never silently change protected business behavior. No feature or paid service is authorized merely because a reference contains it.

Before editing a page:

1. Open this document, the applicable approved feature/spec, and the actual source plus shared components, CSS cascade and data contracts.
2. Run the existing current page using representative fixtures, not private records. Inspect desktop and mobile images at natural size. State actual observed problems, not generic guesses. Audit the workflow as well as visual appearance.
3. Identify the primary task, unnecessary steps, real risk, secondary paths, and data authority. Prefer removal/replacement at the owning source over additive hacks. If a proposed removal affects another app or history, trace that dependency first.
4. Choose the simplest pattern from the decision matrix below. Use confirmed reference-specific decisions; resolve new contradictions before building. For a meaningful redesign, show a preview with realistic data and get owner approval where requested. Do not equate preview approval with implementation verification.
5. Implement the whole interaction, including failure/recovery, responsiveness and accessible input. Review the real rendered app after changes, fix defects at source, and rerun regressions. Use the release checklist in §11. Do not call a passing test or screenshot a final design review.
6. Maintain a small page ledger and evidence; record only reusable decisions in this file. No duplicate research documents, unused UI components, extra styling layers, or needless new dependencies.

## 1. Research foundation and how it was reconciled

The original owner-supplied **Universal UI-UX Design Library.zip** was read again, including all six chapters, the source index, decision template, QA checklist and optional starter CSS. Archive identity recorded in the existing [approved design spec](superpowers/specs/2026-12-26-tux-admin-adaptive-ui-design.md): SHA-256 `23301dbec9451328ab1bdc9565fd6aa11929028ceac6d690227011b7d9d54d97`. This document operationalizes that library for TUX rather than replacing it with a personal taste list. The original source index contained links that had not all been live-checked; the following primary sources were reviewed through their public documentation or indexed excerpts on 26 December 2026. No claim is made to have used private or signed-in commercial dashboards, conducted a restaurant user study, or visually benchmarked every competitor live.

| Reference | What matters for TUX | What we will not copy |
|---|---|---|
| Microsoft Fluent 2: [layout](https://fluent2.microsoft.design/layout), [type](https://fluent2.microsoft.design/typography), [color](https://fluent2.microsoft.design/color), [drawer](https://fluent2.microsoft.design/components/web/react/core/drawer/usage), [card](https://fluent2.microsoft.design/components/web/react/core/card/usage), [motion](https://fluent2.microsoft.design/motion) | Relate spacing to grouping; keep contextual details next to the list; consequence-based color and coherent motion. | Office-specific appearance and excessive control density. |
| Atlassian: [spacing](https://atlassian.design/foundations/spacing/), [radius](https://atlassian.design/foundations/radius/), [elevation](https://atlassian.design/foundations/elevation/), [drag alternatives](https://atlassian.design/components/pragmatic-drag-and-drop/accessibility-guidelines) | Repeated spacing and shape rules; reserve strong depth for overlays; enable nondrag alternatives. | Jira-like project management complexity. |
| Apple HIG: [split views](https://developer.apple.com/design/human-interface-guidelines/split-views), [sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars), [layout](https://developer.apple.com/design/human-interface-guidelines/layout), [motion](https://developer.apple.com/design/human-interface-guidelines/motion?changes=l_1), [gestures](https://developer.apple.com/design/human-interface-guidelines/gestures/) | Resizable neighboring panes, compact navigation, meaningful physical motion, feedback for direct manipulation. Current indexed guidance was available; direct pages required JavaScript. No claim of full live page inspection. | Literal iOS glass across data surfaces, misusing native controls in a web app or copying proprietary fonts. |
| Google / Android: [canonical layouts](https://developer.android.com/develop/adaptive-apps/guides/canonical-layouts), [list-detail](https://developer.android.com/develop/ui/compose/layouts/adaptive/list-detail) | Adaptive structural changes, not scaled-down desktop; broad windows show list and detail, compact windows show one task. | Installing Compose or Material UI into the React app; Android-specific chrome on desktop. |
| GitHub Primer: [PageLayout and resizable Pane](https://primer.style/product/components/page-layout/), [SplitPageLayout](https://primer.style/product/components/split-page-layout/), [layout foundation](https://primer.style/product/getting-started/foundations/layout/) | Real web precedent for a reflowing resizable pane and consistent page topology. | GitHub-specific controls or new component-library dependency solely for resizing. |
| IBM Carbon: [data tables](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines), [forms](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms), [inline loading](https://www.carbondesignsystem.com/building-blocks/core/components/inline-loading/guidelines), [chart axes](https://www.carbondesignsystem.com/building-blocks/data-visualization/axes-and-labels) | Comparison-friendly rows, task-oriented input groups, localized feedback and quantitative clarity. | Enterprise-level settings and large bulk workflows just because they exist in Carbon. |
| Adobe Spectrum: [typography](https://spectrum.adobe.com/foundations/typography/overview), [spacing](https://spectrum.adobe.com/foundations/layout-and-structure/spacing/spacing-overview), [inclusive design](https://spectrum.adobe.com/page/inclusive-design/) | Purposeful text hierarchy, proximity and cross-language legibility. | Adobe-specific color, brand gradients and asset-heavy decoration. |
| Shopify: [visual design](https://shopify.dev/docs/apps/design/visual-design), [layout](https://shopify.dev/docs/apps/design/layout), [product management](https://help.shopify.com/en/manual/products/add-update-products), [inventory management](https://help.shopify.com/en/manual/inventory-and-locations), [purchase orders](https://help.shopify.com/en/manual/inventory-and-locations/purchase-orders) | Merchant-facing language; product editing at point of use; purchase and stock responsibilities separated; same visual language across merchant workflows. | Shopify's multi-channel taxonomy, marketplaces, B2B, warehouse/shipment complexity and duplicated settings. |
| Square: [edit items](https://squareup.com/help/us/en/article/8335-create-and-edit-items), [categories](https://squareup.com/help/us/en/article/8024-create-and-manage-item-categories), [modifiers](https://squareup.com/help/us/en/article/5119-create-and-manage-item-modifiers) | Restaurant-ready product identity, categories and reusable priced extras tied to actual items and checkout/receipts. | Enterprise modifier sets, arbitrary nested options and channel/branch administration unless demonstrably needed. |
| Product precedents: [Notion database views](https://www.notion.com/help/views-filters-and-sorts), [Linear display options](https://linear.app/docs/display-options), [Outlook reading pane](https://support.microsoft.com/en-us/outlook/use-and-configure-the-reading-pane-to-preview-messages-in-outlook), [Slack split view](https://slack.com/intl/en-gb/help/articles/47144721728275-Use-split-view-in-Slack), [Stripe search](https://docs.stripe.com/dashboard/search) | Keep record context while inspecting; purposeful rows/cards; stable filters; side-by-side work; consistent search. Product docs, not an assertion of visual parity. | User-defined dashboards, custom views, complex shortcuts and panes on every screen. |
| Nielsen Norman Group: [visual hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/), [cards](https://www.nngroup.com/articles/cards-component/), [progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/), [usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) | Attention/order, self-contained summaries, fewer decisions, visibility of result and recovery. | The idea that every surface must be a card or everything unfamiliar must be hidden. |
| W3C: [WCAG 2.2](https://www.w3.org/TR/WCAG22/), [splitter](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/), [tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/), [dragging](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html); [GOV.UK error summary](https://design-system.service.gov.uk/components/error-summary/) | Testable accessibility requirements, keyboard patterns, specific errors and recovery. | Arbitrary claim of accessibility compliance without manual and automated evidence. |
| MDN: [container queries](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries), [pointer capture](https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture), [reduced motion](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion); Google [Web Vitals](https://web.dev/articles/vitals) | Actual web implementation mechanisms and performance measurements. | New dependency for a small native browser interaction; animation that blocks workflow. |

**Conflict decisions, not a mash-up of design systems:**

- Treat the existing TUX brand and neutral selection as fixed. Some systems use vivid accent tabs, but the owner explicitly rejected green underlines and selected-state green on cards. Whole neutral selected surface with meaningful programmatic state wins.
- Apple may use richly material-backed navigation; the web administration app is data-oriented. Use an opaque workspace and only restrained material on floating navigation, if readable and fast. No frosted cards, gradients or blur-heavy forms.
- Microsoft/IBM enterprise density is a reference, not the target. Admin uses moderate density, cashier Operations remains denser under its own design contract, Menu can be more expressive. Never make all three look like clones.
- Cards and card-within-card are permitted when they genuinely express a parent/child relationship. Default to whitespace and aligned row groups; nested borders and multiple shadows obscure hierarchy. One subtle contained sub-surface for a useful computed summary inside an editor is appropriate.
- The research library describes persistent drafts; owner removed that workflow. Publish should be one visible action with transient unsaved form state and internal atomic revision/concurrency safety. No manual Save Draft or separate Review page, while undo/error recovery and immutable history remain required.
- Prefer affordable native controls and growing layouts. Do not forbid browser zoom to hide overflow; fix the offending geometry. Wide tables may scroll locally only where information truly needs two axes.
- The owner wants draggable width. A simple nonmodal CSS-grid split with pointer, keyboard and explicit presets is preferred over a new complex docking system.

## 2. Product-specific visual direction

**Design read:** An elegant, calm owner workspace for a small active restaurant, with accurate business data, quick edit loops and a strong sense of position.
**Calibration (local proposed design defaults):** Design variance 3/10; motion 3/10; visual density 5/10. Predictable product UI rather than a marketing hero. Physical analogy: a well-organized counter with a neutral paper ledger and a single green action marker, not a neon control room.

**Composition and character:** neutral, warm/cool balanced existing TUX palette; one purposeful action green; recognizable official mark; readable system type; optically balanced surface depth; quick functional transitions. Premium means fewer visual arguments: consistent hierarchy, intentional spacing, control affordances, precision of edge alignment, truthful states and a stable layout. It does not mean bigger shadows, huge text, huge rounding, animated gradients, 20 KPI cards, arbitrary decorative icons, or auto-generated marketing copy.

**Five-second visual test:** when a screenshot is briefly viewed, the primary heading, current location, main action and single important content anchor should emerge in that order. Hide color temporarily; the hierarchy should survive. See [visual hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) and [Fluent layout](https://fluent2.microsoft.design/layout).

### 2.1 Surface roles and color

Use and revise the existing semantic tokens in `packages/ui/src/tokens.css`, do not create an alternate palette or cascading overrides. Admin refinements to shared tokens need cross-consumer verification or a principled Admin-scoped semantic specialization. Preserve the Operations contract.

| Role | Current light | Current dark | Intended use |
|---|---|---|---|
| Canvas | #F8FAF9 | #0E1110 | Shell and nav backing, no harsh pure white everywhere. |
| Panel | #FFFFFF | #141816 | Main work surface and readable form. |
| Subtle/inset | #F3F6F4 | #1A201D | Well/background for a related section or neutral hover. |
| Ink | #181A19 | #F4F7F5 | Primary content and headings. |
| Existing muted | #6D7470 | #AAB4AF | Secondary content; see measured issue below. |
| Hairline | #E3E9E6 | #29322E | Decorative dividers, not the sole indicator of active input affordance. |
| Action | #1F6B52 | #5FAE8A | Primary action, direct manipulation/focus. |
| Action text | #FFFFFF | #07110C | Foreground on primary action. Never white on pale dark-theme green by reflex. |
| Selected | 9% ink mixed into panel | 9% ink mixed into panel | Neutral filled whole row/tab/card. Distinguish hover and selection. |
| Status | existing success/warning/destructive tokens | corresponding dark tokens | Only real positive, pending/incomplete, rejected/destructive status; add text. |

**Measured baseline at commit `6ab10795330eeb61da35b927054685bbace89e01`:** calculated sRGB relative luminance using the actual token colors and explicit color-mix ratios, not a browser-wide audit.

| Foreground/background pair | Light | Dark | Intended gate |
|---|---:|---:|---|
| Primary text / panel | 17.49:1 | 16.61:1 | ordinary text >= 4.5:1 |
| Secondary text / panel | 4.79:1 | 8.41:1 | ordinary text >= 4.5:1 |
| Secondary / subtle | **4.40:1** | 7.77:1 | ordinary text >= 4.5:1 |
| Secondary / selected | **4.00:1** | 6.63:1 | ordinary text >= 4.5:1 |
| Strong border / panel | **1.70:1** | **2.37:1** | >= 3:1 where this is the essential control boundary |
| Focus green / panel | 6.40:1 | 6.75:1 | >= 3:1 for essential nontext visual cues |
| Primary action text / action | 6.40:1 | 7.23:1 | >= 4.5:1 |

Proposed correction candidates (not applied): Admin light muted `#5D6862` (5.80 on white, 5.33 on subtle, ~4.85 on selected); light essential outline `#77847C` (3.91 on white, 3.59 on subtle, 3.27 on selected); dark essential outline `#6E7C74` (4.09 on dark panel, 3.78 on subtle, ~3.23 on selected). Check exact rendered states including hover, disabled, placeholder, status, focus, images and opacity. Thin passive dividers need not be upgraded into harsh dark outlines; the nontext criterion applies when the boundary is needed to recognize controls or state. White on the current dark-theme action is only 2.66:1 and must not be used. Candidate color values are design proposals, not a claim that a whole theme passes.

Reference: [WCAG contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [nontext contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), [Fluent color](https://fluent2.microsoft.design/color). Normal text at minimum 4.5:1, large text 3:1 as defined in the standard, essential UI cues 3:1. Aim above the minimum where possible.

### 2.2 Typography

Keep the existing Apple-compatible system stack (-apple-system / BlinkMacSystemFont / Segoe UI / Roboto / Helvetica / Arial); no proprietary font downloads. Type sizes are rem-based; don't shrink everything when a pane narrows. Proposed Admin role ramp:

| Role | Typical mobile | Typical desktop | Weight | Line height |
|---|---:|---:|---:|---:|
| Page title | 26–28px | 30–34px | 650–700 | 1.15–1.2 |
| Section title | 18–20px | 20–22px | 600–650 | 1.25 |
| Record title | 16px | 15–16px | 600 | 1.35 |
| Editable field / body | 16px | 14–16px | 400–500 | 1.45–1.55 |
| Label | 13–14px | 13–14px | 550–600 | 1.35–1.5 |
| Supporting metadata | 12–13px | 12–13px | 400–500 | 1.4–1.5 |
| Key amount | 22–26px | 24–28px | 650–700 | 1.2 |

Use tabular numerals for money, time and quantities. A price should be easier to compare than a decorative badge, but not visually overwhelm the product name. Labels stay visible while editing; placeholders never substitute for labels. Long names and Arabic text wrap; avoid Latin uppercase and tightly tracked headings for Arabic. Use locale-aware formatting, logical CSS and bidi isolation for mixed IDs and amounts. Don't truncate business-critical values. Body copy generally fits 50–75 characters per line; long editable text needs its own reading measure, not a max-width on the whole application.

### 2.3 Spacing, alignment, corners, elevation

Map to the existing scale (4, 8, 12, 16, 20, 24, 32, 40, 48 CSS px). Additional values only if a real optical need is recorded. Use 6–8px between label and field; 12–16px between related fields; 20–24px between sections; 24–32px for desktop main padding, 16–20 for mobile; 12–16 for grid gaps. Related text and value stay close; group separation earns whitespace before a visual divider. Align title/content/primary action edges, then check the baseline of rows and form pairs.

Proposed roles: 6–8px small badges or image corners; 10–12px interactive controls and selected tab surfaces; 14–16px cards/editor surface; 18–22px floating mobile nav only. Honor the owner's small rounding at the left/main workspace edge; do not make the entire page look like a nested rounded card. Radius should match physical size and role. Use coherent nested radii where a real inset card is required (outer radius >= inner radius + inset gap). No arbitrary square buttons; squared checkboxes are functional controls, but a soft 4–6px corner is acceptable as long as selection and focus are clear.

Hierarchy by layers: canvas > primary opaque panel > subtle inset grouping > elevated temporary popover/modal. Normal cards use thin edge OR very subtle elevation, not both strong border and shadow. Negative gutters and fixed pixel positioning are a last resort. Use existing shadow tokens sparingly; dark mode uses surface separation primarily. Use an overflow edge cue only when it clarifies scroll. See [Atlassian elevation](https://atlassian.design/foundations/elevation/) and [spacing](https://atlassian.design/foundations/spacing/).

### 2.4 Icons and assets

One coherent icon family, existing Lucide for action icons and exact authorized TUX mark. Standard optical size 18–20px desktop / 20–24px mobile; visible icon smaller than its 44px hit area. Icon-only controls must have meaningful accessible names and tooltips where helpful. Use explicit text for price/status/destructive decisions. Keep canonical [sidebar toggle asset and attribution](https://www.svgrepo.com/svg/493722/sidebar-toggle-nav-side-aside/) and mirror geometry for the right side. Do not replace brand marks or resurrect retired giant promotional product assets. Use actual published product photo URLs in runtime; stable aspect ratio, lazy-load below-fold, local error fallback, image dimensions; never invent product photos. A category without a photo needs a clean title and count, not a giant empty generic artwork tile.

## 3. Layout and navigation

### 3.1 Shared application shell

Desktop retains left rail in normal document layout (expanded approximately 224–248px; collapsed 64–76px). The official logo remains visible; collapsed destination icons retain readable names and active neutral fills. No horizontal topbar rule purely for decoration and no Owner badge repeating permission. Main area fills available width, page header aligns with content; do not cap the whole app to a narrow fixed max-width at zoom-out. Use local reading-width caps only for text/forms. Sticky header must not obscure content or focus; use safe-area padding. Mobile keeps the approved short set of primary tabs with meaningful labels and a More destination; no desktop rail overlay. In compact editor, hide bottom navigation during sustained task if it would cover the editor, and provide clear Back.

### 3.2 Resizable right detail pane (required future implementation)

This is the owner's explicit request for Catalog and a reusable pattern for subsequent pages. Existing `ResponsiveMasterDetail` has only two fixed presets, not a draggable split; its list container is named `orders-workspace` and tab group has an Orders-specific accessible name. Generalize the existing original owner rather than fork a Catalog-specific panel. See source [ResponsiveMasterDetail.tsx](../apps/admin/src/components/layout/ResponsiveMasterDetail.tsx) and [CSS](../apps/admin/src/components/layout/ResponsiveMasterDetail.css). The original Orders behavior must remain supported and regression-tested.

**Geometry contract, initially proposed defaults:**
- Use a 3-column in-flow grid: list `minmax(0, 1fr)`, separator, inspector sized by a single CSS property. Layout pushes content; no fixed overlay, no backdrop, no scroll lock on the list, no hidden list behind the inspector on desktop. The left rail and right panel independently affect available width.
- Calculate available width from the actual workspace container, not solely `window.innerWidth`. Start with inspector min 340 CSS px, list min 330px, usable splitter/gap ~16px, default inspector ~440–460px, max `min(760px, availableWidth - listMin - splitter)`. Wide-screen max may be raised to 860 if a true form need is shown. These values are TUX starting values, not Apple or GitHub requirements. If both minimum widths cannot fit, use compact full-page detail. Re-evaluate the list minimum using real long names and columns. Container queries adapt the list and form independently.
- Provide a visible divider/grip (small visual line, wider hit target ~16–24px, 44px discrete resize buttons on coarse pointers as needed), col-resize cursor, prominent focus and hover/drag feedback. The divider remains reachable without changing the table selection.
- Drag toward the list to grow the physical right panel; drag toward the right edge to shrink it. Clamp at min/max and react to rail collapse/window resize. Pointer capture during drag keeps movement continuous and releases on pointer-up/cancel/lost capture. No text selection during drag; touch action scoped to the separator, never disable scrolling or zoom on page. Use measured inline-axis geometry and account for RTL if the app supports it. Keep interaction frame updates lightweight using a scoped CSS variable and requestAnimationFrame if needed; avoid saving on each move. Save local preference on end for same workspace, clamp restored values, and never write account/business data.
- Support keyboard focusable separator (`role=separator`, vertical orientation, label, min/max/now, controls). Physical left/right arrows resize in predictable direction; Home/End reach limits. Provide explicit Narrow / Default / Wide / Expand / Restore controls or menu so users can resize with a single pointer operation without dragging. APG splitter guidance is useful but its own note warns the example review is unfinished; browser/assistive-tech testing matters. [APG splitter](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/), [WCAG dragging movements](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html), [Primer](https://primer.style/product/components/page-layout/), [Fluent inline drawer](https://fluent2.microsoft.design/components/web/react/core/drawer/usage).
- Use a height-constrained editor region with separate header/tab strip, scrollable content and persistent bottom action area. Do not position Publish below viewport or let sticky headers/footer cover focused fields. Use viewport/safe-area aware height; check real iPhone Safari keyboard and browser bars, not just device CSS dimensions. Do not disable browser zoom. Open a complex editor as full-screen page on small screens; list retains search, scroll, selected category and tabs. Back/Escape honor unsaved-edit guard, restore focus to selected item; don't unexpectedly discard completed server changes.
- Multiple desktop record tabs are per-record and side-pane scoped. Keep draft form state local to each open record, not mixed. Clear/resume only with explicit user intent. Switching tabs never creates duplicate records or loses unsaved input. Close buttons separate from the tab; use standard tab keyboard roles, unique IDs and scroll selected tab into view. Avoid hardcoded Orders labels for Catalog. On compact layout use one active record with Back and an optional accessible list of open records when necessary.
- Animations: animate open/close only (short, functional), not continuous resizing. No lagging eased width transition while the pointer moves. Disconnect handlers, preserve last clamped width on pointer cancel appropriately, no leaks. Prefer a single state owner, add tests before visual refactor, no new independent resize package unless proven necessary.

**Acceptance:** mouse drag in both directions, touch/pen where supported, single-click alternative, arrow and Home/End, restored width on reopening/reload, min/max exact, window resize, 200% zoom, narrow layout, dark theme, two tabs with unsaved edits, no overlapping rectangles, no page overflow, correct focus, sticky controls visible and usable with keyboard open. Verify layout with both left rail states.

### 3.3 Cards, list, table, form, modal decision matrix

| Task | Use | Avoid |
|---|---|---|
| Browse 6 restaurant categories | Compact clickable neutral category cards; icon only if recognizable, name + product count + directional affordance. | Six enormous empty picture areas or repeated nested cards. |
| Compare product price, status, stock counts, orders | Aligned rows/table; identity/photo first, compare values and status quickly. At narrow widths convert to meaningful compact record blocks rather than tiny table fonts. | Large bento gallery for comparable records; hiding essential price/state in hover. |
| Inspect/edit a record | Nonmodal reflowing pane on wide screens; focused page on compact screens. | Modal covering list, tiny popup for long forms, nested dialogs. |
| A form with a computed recipe cost | Group fields logically, section labels, one optional quiet inset summary. | Every field in a separate bordered card or multiple nested shadows. |
| A dangerous irreversible action | Brief specific confirmation with object, effect and consequences; preserve Cancel. | Approval workflow for every low-risk update, vague "Are you sure?". |
| Switch between related collections | Stable labeled tabs/segmented control; neutral whole-selected background; keyboard access. | Decorative underline, two tab rows that do the same thing, pills on unrelated records. |
| Choose from few options | Native select/radio; accessible names. | Custom complex searchable menu for 3 known items. |
| Choose from many inventory ingredients | Searchable combobox, selected rows, unit labels, no duplicate ingredient IDs, one action for each add. | Dump whole inventory into the recipe form. |
| Change live setting | Switch for immediate applied binary state with pending/recovery behavior. | Switch that silently requires another save, or toggling availability twice in two controls. |
| Save field as part of Publish | Checkbox/explicit option/select, not pretending it is already live; stable label. | Live success badge before a response. |

Use [NN/g cards](https://www.nngroup.com/articles/cards-component/), [Carbon tables](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines), [Fluent card](https://fluent2.microsoft.design/components/web/react/core/card/usage). Card nesting is a tool; visual boundaries must represent actual separate information or interaction. Avoid click handlers nested inside a clickable button. Do not convert every list into a card just to look expensive.

## 4. Components, states and interaction craftsmanship

### 4.1 Buttons and inputs

One visually dominant action per task. If a list and editor are visible together, the editor's Publish is primary for the editing task; list Add product is a secondary action or clearly scoped separate primary when the editor is closed. Separate destructive items into contextual actions, using red only for genuine risk. Use action labels that explain what will happen (Publish, Add ingredient, Mark sold out), not technical jargon. Button hit area target 44×44 CSS px for touch and keyboard-visible controls; text does not need to be 44px. Keep the 44px target as a product comfort goal; WCAG 2.5.8 AA minimum is generally 24 CSS px with specific spacing/exception rules, not a synonym for 44px. In small desktop cells, maintain spacing or explicit accessible targets. [Target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)

Controls have rest, hover, pressed, persistent selected, focus, pending, disabled and error states. Hover only on hover-capable pointers, not the only evidence of action. Local pending feedback appears promptly, doesn't resize layout, disallows duplicate submission, preserves readable contrast. Do not add a spinner to every small field. Keep form units and descriptions persistent. Use numeric inputs that support decimal keyboard and appropriate validation without silently rounding business values. Price is integer minor units on the server, presentation uses EGP at appropriate precision. Inventory uses canonical units and quantity micros. Long list search can debounce server calls but must ignore stale responses; client-side search on a small loaded list should feel immediate.

Field validation inline with specific next action; if multiple errors, provide linked error summary and move focus appropriately. Tab to reveal any optional section containing a failed required field. Reuse real primitives (`apps/admin/src/components/ui`), replace defects at the owner; never layer a giant new CSS selector block. [Carbon forms](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms), [GOV.UK error summary](https://design-system.service.gov.uk/components/error-summary/).

### 4.2 Feedback and microinteractions

Motion should explain a change, not delay it. Proposed timing budget: 100–150ms for small state transitions; 180–240ms for desktop pane or disclosure; 220–300ms for a compact navigation transition when needed. Use ease-out for arrival and ease-in for departure, limited distance and predictable origin, do not animate all properties. These timings are local starting values, not claims about a vendor-specific animation formula. For direct drag immediate feedback wins; respect reduced motion, avoid bouncing/parallax, make the final state available even without animation. Use opacity/transform where it does not compromise required in-flow geometry; avoid layout thrash. Maintain actual scroll position. [Fluent motion](https://fluent2.microsoft.design/motion), [MDN reduced motion](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion).

A skeleton reserves the real result geometry for a slower initial load, not a flashy looping decoration. Existing usable data can remain during refresh with a quiet freshness signal; if unavailable or stale, explicitly label it. First-use empty state shows a relevant add action, search-empty shows clear filters, read error shows retry, permission refusal explains what cannot be done; do not present zeros for missing data. Use a short unobtrusive success toast only after confirmation; persistent inline error remains actionable. Keep toasts from covering controls on mobile, do not steal focus or announce the same event twice. [Fluent Wait UX](https://fluent2.microsoft.design/wait-ux), [message bar](https://fluent2.microsoft.design/components/web/react/core/messagebar/usage), [toast](https://fluent2.microsoft.design/components/web/react/core/toast/usage), [Carbon loading](https://www.carbondesignsystem.com/building-blocks/core/components/inline-loading/guidelines).

## 5. Catalog-specific refinement and functional rules

**Approved simplified workflow (26 December):** Categories / Extras; open a category, see its products, add a product in that category; add a category from the outer level. Choose product to open persistent panel with photo, name, category, price, description, availability, recipe, relevant extras/combo. One Publish action; no standalone review page or owner-managed drafts. A simple form for category/extra creation. Keep existing product families and route semantics (TUX/TUXIFY) until explicitly reconciled; category creation must actually appear in the Menu and Operations, not just admin.

**Visual critique of the latest local HTML preview, inspected at 1440×900 and 390×844:**
- The preview improved task hierarchy and made Publish persistent, but large white emptiness below category cards, flat uniform outlined cards, very small labels, repetitive icon wells and repeated page-vs-record heading chrome make it read as generic. Don't fill empty space with fake charts. Instead reduce unnecessary page chrome (subtitle if obvious), use stronger product/category name hierarchy, a soft neutral grouping canvas and richer but restrained, tactile hover/pressed states. Keep enough breathing room around six categories; optimize density to fit all common items on a phone. Scope page labels to meaningful navigation.
- In the editor, repeated horizontal dividers and many identical framed fields create a rigid rhythm. Put photo + identity + common commercial fields together in one clearly named group; recipe forms a second useful group, optional extras/combo a third. Use an inset cost summary only when reliable. Keep field outlines strong enough and corner roles coherent. Group with spacing instead of inserting a new card for every line. Move common editable name/price toward the top, ensure one primary Publish, keep photo editing compact. On wide inspector, use two-column pairs only if labels/values fit; on mobile stack as needed. Ensure required data is not buried behind a generic "More".
- Product list identity and price in the preview are readable; source photos shown in that preview were archived user-owned promotional images for illustration, not verified current catalog images. Real product assets must come from the canonical catalog. Avoid duplicate photo frame decoration or hardcoded sample prices. Do not reuse removed historical assets in the real bundle.
- The latest preview offers fixed expansion only, so it does not meet the new user's drag-resize requirement. Implement §3.2 for the real app (and any revised preview). The mobile preview demonstrates a focused form with sticky Publish; real browser keyboard/insets still require QA.
- Preview interactions passed at 320/390/768/1024/1440/1920 with fixture changes only. That confirms the feasibility of the workflow, not accessibility compliance, runtime implementation, or live data fidelity.

**Existing real code observations, not yet fixed:**
- `CatalogPage.tsx` includes duplicate category choices, bulk editor, manual React draft state and publishing route. `ProductInspector.tsx` is a modal rather than in-flow detail. `ProductEditor.tsx` has repeated visibility/archive controls and separate image upload/save steps, huge lists and multiple technical sections. `PublishReviewPage.tsx` begins with irrelevant copy, technical IDs and schedule status. Opening definition management can create a draft before any edit.
- `newProductForShop` initializes `family: null` while Menu `product-routes.ts` routes TUX and TUXIFY by category + family, and `ProductCategoryPage.tsx` filters by that family. Fix the contract rather than hiding the symptom. Ensure new categories/products, names, photos, prices, sold-out state and extras reach the actual public catalog and Operations config readers. Don't break old links or receipts.
- **Retire user-facing/executable legacy features:** Save/Resume Draft, Review & Publish standalone surface, independent bulk editing, shop-copy UI/workflow, scheduling, recurring availability, standalone version restore UI, duplicate overrides, first-run guide overload, numeric order entry, draft/version banners. Retire active runtime code and obsolete tests only after dependency audit; preserve migration history append-only, historical financial/audit facts and any preexisting pending actions with safe resolution rather than silently deleting them. Retain the trusted publish transaction, shop/auth/role scope, optimistic concurrency, idempotency, exact validation and atomicity behind the UI. No automatic publishing of unrelated old drafts; explicit recovery/reconciliation when older saved edits exist.
- Photo can be chosen and previewed on creation; trusted server validation and upload completion must precede final publish. No half-created visible product or dangling image references. Failure retains form data and provides useful error/retry; no real success until publish transaction confirms. No new UI to stage arbitrary drafts.
- Publication displays exact intended scope/changes inline (one-line detail, no separate routine approval). Completed orders retain historical amounts and recipes according to existing contracts. Direct owner actions do not require second-owner approval; backend access separation remains.

### 5.1 Catalog / Inventory / Purchasing relationship

**One source for each kind of fact:**
- Catalog owns sellable identity, descriptions, display price/photo, category and order, availability, best seller, recipe links (ingredient identity + quantity), extras and combo relationships. It does not own actual current stock or supplier invoice prices.
- Inventory owns ingredient definitions and base units/conversions, actual stock balance, reservations/consumption/waste and cost authority. A product recipe references existing ingredient IDs.
- Purchasing owns supplier/receipt information, purchase unit conversion, actual purchased quantity and price; receipt creates recorded stock movement and updates cost using existing rules. Do not invent purchase ordering/warehouse approvals just to model a small restaurant.
- Estimate recipe ingredient cost using verified canonical costing, not manually entered duplicates. Missing cost/quantity or incomplete recipe must surface as unavailable/partial instead of a misleading zero or true gross margin. A food-cost estimate excludes labor, rent, fees, tax and other costs unless the domain already includes them. Any displayed gross margin is clearly labeled **ingredient-based estimate**, not net profit. Validate extras/combos and stock consumption rules; do not pretend a custom modifier is inventory-linked if the source cannot prove it.
- Publish updates public Menu and Operations config through the canonical authorized mechanism. Existing sale/reservation/complete/cancel/refund paths retain their business semantics. Test these together using synthetic purchase, stock, price and order scenarios. No data duplication; inventory movement is tied to actual order lifecycle, not UI preview.

## 6. Rules for next screens (scope is not an implementation approval)

For every screen, ask: **what decision does this page enable, does it need its own page, and what exact source is authoritative?** Do not redesign Home until the rest of the workflow is simplified, as requested.

| Surface | Dominant use/task | Layout direction |
|---|---|---|
| Orders / Online orders | Find record, verify status/payment, inspect receipt, authorized action | Existing order history vs online orders tabs; time/search/status/source; clickable meaningful metrics; record pane, compact full page; no duplicate identity/timeline/financial breakdown. |
| Catalog | Create/update item and publish | §5; categories as summaries, products rows, one editor, no separate manual draft. |
| Inventory | Know actual stock, shortage, cost; adjust/waste/count if needed | Search and meaningful quantity/status rows grouped by ingredient. Clear unit; warning only when threshold actually triggered. Contextual detail and explicit stock movement, not an enterprise alert dashboard. |
| Purchasing | Record a purchase/receipt quickly | Supplier/date/items/unit/quantity/unit price with computed total, clear stock impact. Show recognized inventory items. One submit, preserve partial/retry semantics and existing payment/stock consistency. |
| Customers | Find customer and meaningful order/contacts | Compact search/list and detail; sensitive data only as authorized; no duplicate customer definitions, empty marketing fields or unnecessary segmentation. |
| Staff | Owner oversight of actual work, hours, pay/shift | Simple actual records and meaningful state; preserve permissions and financial history. Not enterprise HR. |
| Delivery | Essential zones/fees and fulfillment info | Minimal meaningful fields; exact currency; avoid duplicate rules or technical IDs. |
| Finance / Reports | Reconcile cash/payment, profitability/stock cost, reporting | Correct period/scope, verified totals and traceable details. No false trends, pie charts for unrelated measures or dashboard-themed decoration. Clear data alternatives and print/export only when needed. |
| Settings | Necessary real configuration | Audit later; group by user's task, remove duplicate controls after review. Preserve device/cashier authentication and protected settings despite retired monitoring pages. |
| Home (last) | Glance at what's actionable today | Build only from validated surviving pages and indicators. Each KPI must answer a real question and navigate to explained underlying records. Do not create a duplicate alerts page. |
| Operations / Menu | Distinct audience | Keep approved cashier high-density POS and branded customer journey, not Admin layouts pasted into them. Cross-app catalog and order authority must remain coherent. |

## 7. Data, tables, filtering, charts and records

Maintain consistent column alignment: identity left, numeric values right; units visible, tabular figures, clear semantic headers. Sorting has explicit direction; stable identity, not array index. Search/filter/order are separate state; clear a filter without losing query unless the button explicitly clears all. Preserve context upon reopening detail/back. No chips for unused filters, no repeated filter selector for the same field. Use visual and programmatic selection state. Mobile render the same record with reordered visible fields, not another independent state engine. Use local horizontal scroll for truly wide comparative tables (not for ordinary forms or text). Avoid sticky headers covering focus and use `scroll-margin`/scroll-padding appropriately.

Every money value includes appropriate EGP formatting and rounding; distinguish negative, zero, pending, missing and stale. Use period, unit, series label and real comparisons for charts, with linked underlying records and data alternative. A clickable KPI filters/drills to exactly matching records; never click a static decoration. Use reports/receipts preserving source data, repeated headers/page numbers and local date/timestamp scope; check print/readability. Maintain Cairo/shop timezone semantics for business dates, separate date-only strings from instants, surface the format and make custom date fields wrap within the viewport. No disabling zoom because date fields overflow. [Carbon axes](https://www.carbondesignsystem.com/building-blocks/data-visualization/axes-and-labels), [MDN date input](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/date), original library §04.

## 8. Accessibility, localization and responsive behavior

- Use native semantics where possible: button, input, select, table with headers, links for navigation. Accessible labels describe action and object; meaningful headings, skip links, real focus order, visible focus, live feedback and programmatic states; only a genuine modal traps focus. Use WAI ARIA patterns only as necessary. For keyboard users, contextual Back, Escape, Tab, arrows, Home/End and focus restoration are part of the task, not optional polish.
- WCAG 2.2 AA is the target; check 4.5/3:1 contrast, 200% text resizing, reflow around a 320 CSS px viewport (including 400% equivalent at 1280 where applicable), focus not obscured, non-drag path, no color-only meaning. 44px is our comfortable hit-area goal on touch. Confirm labels, error summaries, screen reader reading order, reduced motion and system/high contrast. Do not claim AA from automated tools alone. [Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), [resize text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html), [focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html).
- Test 320/360/390/430 phones, 768/1024 tablet, 1280/1440 laptop/desktop, 1920 wide; portrait/landscape, variable width inspector and rail; 100%, 125%, 150%, 200% browser zoom and applicable 400% reflow. Layout changes at content limits, not device brands. Use CSS Grid/Flex `minmax(0,1fr)`, `min-width:0`, `overflow-wrap`, `clamp()` for padding or heading, container queries for component density; never global CSS overflow hiding as a fix.
- Mobile input size >=16 CSS px to avoid unwanted focus zoom behavior on iOS Safari; preserve user pinch/zoom. Actual iPhone/Safari keyboard requires device check or correctly identified WebKit emulation, no false certification. Use safe-area insets, dynamic viewport/keyboard considerations, scroll currently focused input above action area. Long Arabic and Latin names/currency must coexist without clipped rows or labels. This file does not create translation features that do not exist; verify the languages actually supported.
- Don't install new design fonts/component systems solely for polish. Prefer local assets, minimal JS, semantic tokens and existing shared UI. Clean obsolete styles/tests only where behavior is intentionally retired. Cross-consumer tests for every shared owner change.

## 9. Smoothness is measurable

Visual quality is also interaction timing and stability. Public good thresholds from [Web Vitals](https://web.dev/articles/vitals), evaluated at 75th percentile separately for mobile and desktop field data: LCP <=2.5s, INP <=200ms, CLS <=0.1. Use these as targets, not claims TUX currently meets them. Local trace and synthetic tests cannot establish real field percentile.

Additional proposed TUX local budgets on representative hardware/fixture:
- Immediate visible feedback for selection/input (<100ms as a design target; measure, don't claim by inspection).
- A pane opens and usable content is displayed without waiting for unrelated network calls; pending UI if true backend read required. Keep already loaded data when navigating logically.
- Use dimensions for photos and placeholders; avoid layout shifts after remote assets or data resolve. No repeated layout thrashing on drag; profile with browser Performance track, identify long tasks (>50ms) and avoid unnecessary route-wide rerenders; test lower-end phone emulation + throttled connection.
- No extra animation dependency or broad animation on list reflows. Avoid overfetch; query cache with scoped keys, targeted invalidation and correct mutation fences. No optimistic "published" status before remote confirmation. Authoritative data correctness wins over perceived speed.
- Compare actual compressed JS/CSS and shipped assets before/after; report size changes, do not remove dependencies used by other surfaces just to reduce bytes. Keep image payloads appropriate to use. No images from mockup persisted to production by default.

## 10. Decision record and visual review method

For each page create one small entry in the ongoing execution ledger:

```text
Page + source owner:
Current commit / fixture:
Primary owner task and success:
Current observed workflow / screenshots:
Features: keep / remove / simplify (and why):
Applicable source(s) and choice; conflicting reference resolution:
Shared component / data authority / protected behavior:
Desktop and mobile intended hierarchy + states:
Targeted verification, actual findings, before/after captures:
Known gaps (real device / live service / unsupported scenarios):
Next exact page or correction:
```

Evaluate a rendered screen, not just source or AI opinion. Inspect full capture, zoom 100%, then grayscale or blur to see hierarchy. Check actual spacing with browser devtools when uncertain; record concrete defect (e.g. photo region occupies 30% of pane while price below fold; control boundary contrast 1.7; Publish hidden at 390×844; side pane overlaps list). Compare to agreed target and one primary reference; do not blindly copy screenshots. Ask for the smallest decisive evidence if needed.

**Visual audit scorecard (local heuristic, not a certified industry rating):** hierarchy/task clarity, typography/legibility, spacing/alignment, surface/color semantics, adaptive geometry, state/interaction clarity, accessibility/performance. Score each 0–2 (0 broken, 1 needs improvement, 2 meets observed criterion), total /14. For a visual acceptance candidate all seven should be 2, or record explicitly agreed exceptions and evidence; no critical failure regardless of score. It is not a substitute for user preference or functional tests. Do not assign success score to untested conditions. Review on actual desktop and mobile, not one screenshot cropped to a device frame.

### 10.1 User-task usability tests

Use representative synthetic fixtures and plain task goals instead of telling the tester which buttons to click. Record completion, wrong turns, elapsed time, assistance, errors and comments; note whether the tester is an actual owner/cashier or the reviewing engineer. Compare with before version without making up results.
- Open a category, change a price and publish; verify result in Menu and Operations.
- Add a new category and a product with photo in it; verify legitimate category/family path.
- Add/remove a recipe ingredient and see its canonical unit/cost; receive purchase and check stock change; perform normal sale and verify expected movement.
- Open two records in pane; resize, switch, close with unsaved edits; verify no hidden edits publish.
- Discover archived/sold out status, correct availability and see appropriate feedback.
- Find a real order scenario through date/search/filter; clear one filter and return from detail; confirm quantities/payments.
- Use phone keyboard on price, recipe amount and custom date inputs; zoom and navigate without clipping.
- Simulate latency, permission denial, server failure and another owner updating the same record. Form must recover without false success or duplicate mutations.

## 11. Verification checklist (mandatory before claiming a UI correction done)

Each claim must identify commit/build, theme, viewport, fixture and actual tests; if unavailable report NOT VERIFIED. Visual captures need genuine rendered output, never mockups passed as production evidence.

- [ ] **Scope:** current owner-approved workflow; source paths and affected consumers accounted for; no extra features, no hidden override CSS, obsolete UI removed at original source; migrations/history preserved.
- [ ] **Hierarchy:** primary action apparent; no duplicate headings/data/filters; clear active state; readable data; no gratuitous cards/icons.
- [ ] **Visual:** inspect desktop, compact and mobile renders in light/dark; test hover/pressed/focus/selected/disabled/error; verify actual contrast pairs; inspect scrolling edges, alignment, corners, image fallback, long names and localized text.
- [ ] **Adaptive:** viewport matrix, zoom/200% text, browser reflow, no root horizontal scrolling; content-based pane widths; no sticky overlap; keyboard and safe-area behavior.
- [ ] **Input:** keyboard navigation and focused control visible, accessible name/role, screen-reader route/feedback smoke, reduced motion, touch targets, dragging alternative. Manual review plus automated accessibility checks if available.
- [ ] **Forms:** required fields, decimals/units, invalid input handling, real submission pending/success/failure, dirty exit/back, slow or conflicting changes, duplicate submission prevention, static and fresh data reconciled.
- [ ] **Cross-app:** pricing/photos/categories/extras/availability and canonical ID propagation, purchase/stock/recipe/consumption, order history and finance/auth boundaries where affected. No real private records in screenshot or tests.
- [ ] **Runtime:** targeted RED/GREEN tests, unit/contract tests, typecheck/lint/build and real browser e2e with applicable fixture matrix. Rerun prior Orders and Menu/Operations regressions when shared changes affect them. Include failure details and distinguish skipped tests from passes.
- [ ] **Performance:** measure local traces and size; field CWV only when available; confirm no unnecessary API/CPU churn, stable layout, no duplicate fetch or animation dependency.
- [ ] **Evidence:** before/after screenshots at comparable widths; designer self-review separately from tests; verify final code not preview. If a real mobile device, production or screen reader cannot be tested, distinguish it from browser-only evidence.
- [ ] **Release:** reviewed local changes, no squash merge or deployment unless owner authorizes; no fake status. Clean branch diff, no accidental generated artifacts or secrets. Follow [repository governance](REPOSITORY_GOVERNANCE.md).

## 12. Source traceability against the supplied library

| Original section | Retained and adapted |
|---|---|
| 01 Visual foundations | §2: semantic palette, tested contrast, roles for type/space/radius/elevation/theme/icon/motion. |
| 02 Components and forms | §3.3–4: row/card choice, visible labels, validators, select vs combobox, switch vs checkbox, dates, badges, upload/recovery. |
| 03 Navigation and layout | §3: shell, tabs, master-detail, focus/Back, adaptive layout, progressive disclosure and new resizable pane. |
| 04 Data and exports | §5–7: canonical data, financial amounts, recipe units, sorting, filters, charts, print/export only when needed. |
| 05 Feedback and recovery | §4, §5, §9: pending/empty/error, confirmed feedback, high-impact confirmation, upload guards, internal version safety without visible draft feature. |
| 06 Research and quality | §8–11: user tasks, QA matrix, keyboard/touch/localization, regression evidence and review discipline. |
| Decision template, QA, Sources, starter CSS | Decision entry §10 and QA §11; same sources rechecked selectively; existing TUX tokens instead of installing an incompatible starter palette. |

### Maintenance and immediate next step

After research, the next scoped job is a refined Catalog preview/implementation according to the agreed simplified workflow and §3.2 resizing. Use this file as the preflight and acceptance reference for every subsequent Admin page. The current review did not modify runtime source, certify the full app, publish anything, or remove production data. Improve real design at the source, visually inspect the result each time, and record new explicit user decisions here without importing unrelated enterprise patterns.

## 13. Dynamic experience audit: responsiveness, loading, optimistic feedback and live data

**Added 26 December 2026 after the owner's explicit question.** A premium product is not certified by static anatomy, even if every screenshot is beautiful. Inspect transitions as well as end states: what the observer perceives immediately after intent, during uncertainty, when a result arrives, and when other owners or the cashier change the same data. The following is an expanded research requirement and source-based baseline, **not** a claim of executed runtime scenarios or newly implemented real-time functionality.

### 13.1 Baseline from the current source, not a production latency measurement

At local baseline `bd818dc`:
- `apps/admin/src/app/queryClient.ts` has 15-second default stale time, refetch on focus/reconnect, one conditional read retry and no mutation retry by default. This is a useful foundation but does not prove a continuous live connection.
- `apps/admin/src/orders/useOrders.ts`: list, KPI and selected order queries refetch at 20-second intervals. `OnlineRequestsPanel.tsx` similarly polls at 20 seconds. Catalog workspace/publishing in `useCatalog.ts` poll every 30 seconds; its advanced query has 30-second stale time. Inventory workspace in `useInventory.ts` has no explicit polling; only stocktake eligibility has a 15-second interval. There is no unified Admin push subscription found by searching current runtime sources. Menu's visible-document lifecycle refreshes every 15 seconds and on focus/online; the Operations browser session client's configuration timer is five minutes (initial refresh also exists). Other refresh paths may exist; these intervals are code configuration, not measured cross-app propagation delays.
- Catalog initial load renders a generic loading message. Catalog and Inventory return a full error layout on workspace query `isError` even if cached data still exists; this is a concrete re-render/dirty-editor risk on a background error to reproduce. `AdminStates.tsx` provides a generic skeleton band; Orders already separates no results from errors and supports loading next page, but the skeleton isn't matched to each layout.
- Catalog immediate availability currently waits for server success, clears the active draft and awaits invalidation of relevant queries. Purchasing mutation success invalidates the relevant keys; receiving/returning also invalidates Inventory. Searching non-test Admin sources for `onMutate`, `setQueryData`, `placeholderData`, and `prefetchQuery` returned zero matches. Local form state is present; a consistent optimistic server-data strategy is not present in the searched source. No need to add optimism where financial/stock correctness would be compromised.
- `adminFetch` accepts `RequestInit` (can support AbortSignal) but inspected Orders and Catalog query functions do not forward Query's cancellation signal. Key isolation helps avoid wrong-scope display, but does not cancel unnecessary work. Need a rapid-search/switch test before changing this. No workspace-wide source of `dataUpdatedAt/isRefetchError` status was found in the Admin source scan; do not call the existing UI real-time merely because it periodically refreshes.

### 13.2 Interaction feedback decision rules

| Type of interaction | Immediate UI effect | Confirmation / failure |
|---|---|---|
| Local selection, filter, expanded state, pane drag, typed input, category browse with cached data | React immediately, no networking gate; use local state and restrained motion. | Preserve selection/focus/scroll; show pending new search scope explicitly. |
| Cold page request | Shell and route transition immediately; skeleton approximating the actual layout (matching row heights / image boxes / headings). | Replace without a jump; failed initial request shows Retry. Don't render fake values. |
| Background refresh with same authorized scope | Keep last confirmed content and active editor mounted; tiny refresh cue only if useful; no page flash/spinner takeover. | Update in place; on failure mark stale with last confirmed timestamp and manual Retry. Restrict changes requiring fresh data. |
| Reversible, isolated presentation preference or approved low-risk mutation | Optimistic pending state; for a server-backed setting, record previous confirmed value and operation ID. | On success reconcile response; on definitive failure undo the provisional update, show error/Retry and preserve intent. Use exact current version if available. |
| Product price/photo/category/availability publish | Show edited form immediately; Publish becomes Publishing…; optional pending row or value marked as such, never silently change displayed live state. | On confirmed success patch from canonical response where adequate, then reconcile in background. On validation/conflict/failure preserve form and explain. Other owners, Menu and Operations receive only confirmed published state. |
| Purchase receipt, stock adjustment, refund/payment, completed order, reconciliation, financial record | Immediate processing feedback; disable only duplicate relevant action. Do not speculatively modify authoritative totals/ledger/history. | Apply trusted transaction result, refresh affected views; if timeout outcome unknown, query status by retained idempotency key before any retry. |
| Permanent archive/removal or high-impact write | Specific consequence and appropriate confirmation; fast feedback. | Preserve historical references; offer undo only for real supported inverse operation. |

Three phases must be distinguishable: **intent recorded locally**, **request pending**, **server confirmed**. Optimism is not a permission shortcut, and optimistic "Saved"/"Published"/"Paid" is prohibited. A client timeout can mean the server committed; don't roll back the database or create a new command by guessing. Scope mutation IDs/caches by user, shop, entity and operation; cancel conflicting reads if needed, reconcile confirmed responses, reject stale replies, handle parallel edits using the existing revision fences. Never copy a rollback snapshot over a newer confirmed edit. Keep forms available on failures and don't block unrelated UI while one row is pending. See [TanStack optimistic updates](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates), [cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation), [placeholder data](https://tanstack.com/query/latest/docs/framework/react/guides/placeholder-query-data), [defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults), [React useOptimistic](https://react.dev/reference/react/useOptimistic). TUX already uses TanStack Query; use one appropriate pattern rather than combining two independent optimistic state stores.

### 13.3 Loading, transitions, useful anticipation and recovery

- **Cold vs warm vs refetch:** do not show one generic loading screen for all. Cold data needs layout-specific placeholders; warm cached results stay visible; forced refresh can show a small quiet indicator near affected content; loading more adds a footer/rows rather than replacing the entire table. Skeleton delays (~120–200ms) avoid flashes on quick operations; tune with traces, not artificial minimum delays. For uncertain longer tasks, after around one second add meaningful status if the operation is still pending. Don't manufacture percent progress; determinate only for measurable work (file bytes etc.). [Fluent wait UX](https://fluent2.microsoft.design/wait-ux), [Fluent skeleton](https://fluent2.microsoft.design/components/web/react/core/skeleton/usage), [NN/g response time limits](https://www.nngroup.com/articles/response-times-3-important-limits/) are guidance, not a guarantee of modern network performance.
- **Anticipation:** prefetch likely detail on deliberate keyboard focus/hover dwell or edit navigation only if the endpoint is authorized and cost/benefit measured. Use same-scope cache placeholders, never stale data as the result for a different filter, shop or user. Avoid prefetching every row's detail or refetching all pages at once. Abort obsolete requests, deduplicate identical work, retain data from current scope on transient failures and avoid input reset. For search, defer expensive remote work (e.g. 150–250ms debounce); the text itself responds immediately. Use stable row identities and consistent local sorting.
- **State-driven rhythm:** immediate pressed response, clear focus, subtle hover, direct pointer drag, stable open/close motion; no full-page fades between frequent actions. Use skeletons that match actual content dimensions; no animated shimmer in reduced motion. Show progress on the action that initiated it; clear it when resolved, not after an arbitrary delay. Use a short success acknowledgement only after truth; error near the failed action. Preserve scroll on return, browser history and menu state, no focus jump on asynchronous data refresh.
- **Connectivity:** distinguish loading, refreshing, verified-at, stale, reconnecting, offline, unauthorized, read-error, write-error, conflict, unknown write outcome and partial data. No permanently pulsing green "Live" badge. A live marker means a verified healthy transport and recent data for that scope; if just polling, use truthful "Updated just now" only when a read succeeds. `navigator.onLine` is a hint, not proof of API reachability ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine)). Preserve last confirmed data on temporary read failure, mark stale; on authorization revocation clear data promptly. Respect scope on logout/shop switch. Don't promise offline writing in Admin; Operations has an existing separate local-first/sync contract and must continue to honor it.

### 13.4 Cross-owner live experience and economical transport

Distinguish two goals: (a) the interface feels responsive locally, even on latency; (b) data truly reflects remote actions across Admin, cashier and Menu. A green dot or animation cannot solve (b).

Recommended design exploration, not an instruction to install a service:
1. First use existing scoped cache and trusted mutation responses, targeted invalidation, focus/reconnect and visibility-aware refresh. For Orders/Online orders and product availability, verify actual end-to-end delay; choose a measured foreground refresh target (proposed 5–10s for order/status, 10–30s for lower urgency) only if request cost and load allow. Avoid polling historical reports aggressively. Stop polling or reduce frequency when hidden, no duplicate intervals; use backoff and jitter after failure, coalesce invalidations.
2. If the measured delay of orders arriving or prices/sold-out state is unacceptable, evaluate **authorized server-generated change notifications** (SSE/WebSocket/private realtime invalidation), not blanket direct database subscriptions. With five owners and one cashier, small ID/version/shop-scoped change notifications can trigger an existing trusted read. Preserve session/cookie and authorization architecture; never expose protected underlying data, service keys or cross-shop streams. Do not add a service without need. If considering Supabase Realtime review its [database-change approaches](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes) and [authorization](https://supabase.com/docs/guides/realtime/authorization); existing Admin session model must be compatible before choosing a transport. Direct change subscriptions are not a free bypass of server policy.
3. On reconnect perform a scoped authoritative resync before declaring fresh; dedupe by revision/version, handle dropped/duplicate/out-of-order notifications, never reset unsaved editor values because a remote event arrived. If remote changes same record while form dirty, show a clear scoped conflict, retain the input, do not silently overwrite.
4. Verify Admin A and Admin B, Menu and browser/desktop Operations each converge on canonical data after price/photo/availability publication. Measure commit-to-visible time separately per consumer with two sessions; refresh menu/config more promptly if needed, while preserving price snapshots for existing baskets/orders and offline Operations. Not all pages need realtime or even background polling.

### 13.5 Dynamic QA matrix — execute and record per affected page

These are proposed local engineering goals; label environment/device, network shaping, fixture, exact command IDs and actual observed timestamps. Throttle using browser tools or explicit delayed mocked server responses; run real backend integration separately. Do not misrepresent synthetic latency as production. [Optimize INP](https://web.dev/articles/optimize-inp) supports profiling interaction latency; use Web Vitals thresholds in §9 as field goals.

| Scenario | Evidence required |
|---|---|
| Navigation cold, cache warm, back/forward and tab return | First input feedback time, first meaningful content, stable geometry and previous list/scroll. |
| Network 0/250ms/1s/3s/10s response delay, slow mobile CPU/network | Video/traces of pressed/pending/skeleton, usable unrelated controls; no layout flash; truthful completion. |
| Initial load failure vs background read failure | No fake empty state; cached scope survives if allowed, accurate stale status/Retry, dirty form intact. |
| Rapid typing, filter change, shop switch, record tab switch | Abort/ignore obsolete requests, no wrong result, no leaked prior-shop data, no stale overwrite. |
| Optimistic reversible change succeeds, rejects, conflicts, times out after commit | Provisional state marked, rollback only when definitive, retry same intent, verified canonical state, no duplicate old value. |
| Double click publish/receipt/payment, repeated Enter, close during pending | One authoritative effect or idempotent replay, no duplicate stock/finance entries, no fake success. |
| Two-owner concurrent updates: same record vs unrelated records | Relevant refresh remains local, unsaved input preserved, revision conflict explicit, exact canonical final state. |
| Fresh order arrives or status changes while Admin viewing | Measure server-commit-to-visible on second session, no focus stolen, row and totals match authoritative query. |
| Publish price/photo/sold out across Admin, Menu, Operations | Measure propagation per consumer, current order snapshot unaffected, no inconsistent availability; retry/reconnect tested. |
| Offline, Wi-Fi but API unreachable, reconnect, expired session | Correct last verified/stale/offline state, recover by scoped refresh, no unauthorized actions/data, no accidental auto-replay. |
| Resize/drag, animated pane, mobile keyboard, scroll on update | Real interaction trace, no janky width easing, stable focus and action footer, no global horizontal overflow, reduced-motion alternative. |
| Long-running upload/report/export | Accurate progress or indeterminate feedback, retry/cancel behavior actually supported, retained inputs, no blocked unrelated tasks. |
| Resource usage | Request count/API bytes, cancellation, rendering budget, no runaway polling, duplicate subscriptions, event/listener leaks or all-page refetch. |

**Remaining audit dimensions before an application-wide UI acceptance claim:** visual consistency; workflow efficiency (click count, time/error rate); complete presentation states; interaction responsiveness and perceived speed; actual multi-client data freshness; concurrency/idempotency and offline recovery; responsiveness/keyboard/zoom; localization and accessibility; data correctness and cross-app propagation; performance/network/bundle; real task usability and before/after visual evidence. Each must be assessed against the actual implemented page, not merely checked off in this design file. Prior preview verifies only fixture interactions/layout. No runtime source, DB, API, GitHub or production change is authorized by this research addendum.
