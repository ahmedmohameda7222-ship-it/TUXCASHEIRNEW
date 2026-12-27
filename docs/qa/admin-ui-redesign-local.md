# Admin redesign, local QA

Baseline: main `2b27e84193be2dfda5d085ff5b4a8e84263bb2b3`. Synthetic fixture browser tests only, no production requests/writes/deployment/merge. Installed PWA/native startup separate. Authorization and money/quantity commands preserved.

| Entry | Design and business-safety focus |
|---|---|
| `/` Home | Compact account/restaurant identity, dominant net sales, paid/active, short payment preview, freshness, attention and restaurant controls. |
| `/purchasing` Purchases | Supplier-first list, value hero, recorded/outstanding row, precise scope and cancelled count, search + transactional filter sheet. |
| Purchase detail / new | Supplier and status, total/paid/remaining, line and payment history, preserved record/return/cancel guards and full-page detail. |
| Purchasing Contacts | Phone, known balance with unknown-history note, linked purchases/history, role-safe edit/delete. |
| `/orders` + detail | Read-only owner directory, canonical totals, delivery and payment facts; incomplete/discrepant recorded breakdown explicit, never rewrite financial amounts. |
| `/inventory` | Count filters and search/sort, available quantity and units, hide pagination on a single page, original dock/detail. |
| Item/stock forms | Existing unit conversions/opening quantity and known/unknown cost, new before/change/after preview and maximum removal plus safe integer guard, unchanged no-negative rules; count progress/review. |
| `/catalog/products` | Existing category/product/publish guards, responsive editor, grouped EGP list, derived recipe cost per product or explicit unavailable. |
| `/finance`, expenses, daily close | Unresolved attribution warning before accounts, permission-safe order link. Original reconciliation unchanged; late adjustment not double-counted. |
| Home offline conflicts | Terminal/server outcome language, optional technical reference copy, explicit stale evidence and original confirmation gates. |
| `/whatsapp` + thread | Existing verified health model, separate setup/reply shortcuts and read-only full-page inbox/thread. |
| `/more` and Restaurant | Grouped icon/title rows, flat phone navigation; clear configured/live hours, next-day closing and toggle impact. |
| Staff/Customers/Delivery/Reports | Preserve existing feature and access boundaries; shared adaptive shell. `/settings` remains retired. |

Anchor fixture identical before/after: 6 recorded and 1 cancelled purchase, EGP 1,415.00 and EGP 490.00 known outstanding. Baseline 3 complete rows above floating nav; improved hierarchy and compact shell 4; no horizontal overflow. Prior actual Chromium 45/45 purchasing/shell, WebKit iPhone profile 3/3, and partial full/matrix run before executor cold reset. Those are historical intermediate build evidence and not a final candidate pass. Do not treat physical iPhone, native installation, thermal printing or Meta provider as verified by browser simulation. The historical synthetic Order fixture 125 line + 15 fee + 125 recorded total has incomplete price information, now explicitly identified without invented discount or changed order total.
