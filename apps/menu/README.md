# TUX Menu

Public storefront for TUX, using React, TypeScript, Vite and Tailwind CSS.

## Routes

- `/`: home and published best sellers.
- `/order-now`: order builder and cart.
- `/tux-burger`, `/tuxify`, `/hawawshi`, `/fries`, `/combos`, `/drinks`: canonical category routes.
- `/products/:slug`: category deep link.

All products, images, availability and checkout policy come from the published catalog. No checked-in fallback prices or direct Supabase browser mutation authority. Order submission uses the trusted order-intake endpoint and stable checkout idempotency.

From the monorepo root:

```bash
npm run dev:menu
npm run typecheck:menu
npm run build:menu
npm run test:e2e:menu
```

See [deployment](DEPLOYMENT.md) and the [monorepo README](../../README.md).
