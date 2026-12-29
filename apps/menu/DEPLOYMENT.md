# Deployment Guide — TUX Menu (Phase A)

TUX Menu is an independent Vite + React browser application inside the canonical `ahmedmohameda7222-ship-it/TUXCASHEIRNEW` monorepo. The Operations application remains a separate Vercel project and retains authority for Operations, API routes, and cron behavior.

## Vercel project contract

Configure the Menu Vercel project with:

- Repository: `ahmedmohameda7222-ship-it/TUXCASHEIRNEW`
- Root Directory: `apps/menu`
- Framework: Vite
- Install command: `cd ../.. && npm ci`
- Build command: `cd ../.. && npm run build:menu`
- Output Directory: `dist`
- SPA rewrite: `/(.*)` → `/index.html`

The repository has one authoritative npm lockfile at the monorepo root. Do not add or restore `apps/menu/package-lock.json`. Menu deployment must install from the root lock and build the `@tux/menu` workspace from the repository root.

## Monorepo commands

Run these commands from the repository root:

```bash
npm ci
npm run dev:menu
npm run typecheck:menu
npm run build:menu
npm run test:e2e:menu
```

The production build output is `apps/menu/dist/`.

## Browser-visible configuration

```dotenv
VITE_TUX_SHOP_ID=
VITE_CATALOG_PUBLIC_URL=
VITE_ORDER_INTAKE_URL=
VITE_SUPABASE_URL=
```

Set the authorized shop UUID and explicit public catalog/order-intake endpoint URLs. The optional public Supabase URL derives the function URLs when explicit URLs are omitted. No client-side Supabase database connection or anonymous key is required by Menu.

Do not place private server secrets or service-role credentials in Vite environment variables. Without a configured, available published catalog the Menu displays the unavailable state; it never substitutes static product prices.

## WhatsApp ordering

The Menu uses the restaurant phone published from Admin. WhatsApp continuation is offered only for a valid published Egyptian mobile number. The canonical order is submitted first through order-intake before any WhatsApp continuation. The V2 public catalog request opts in to published opening hours using `includeHours=1`; older responses without schedules remain browseable and show no invented times.

## Architecture boundary

Root `supabase/migrations/` is the only executable database migration authority. The removed legacy setup SQL is historical Git material only. Admin is a separate application; Menu has no Admin route or direct database mutation authority.
