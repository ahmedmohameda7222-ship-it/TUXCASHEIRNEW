# Geoapify Free provider setup (location services, not delivery activation)

## Provider and billing

Geoapify Free supports commercial use with required attribution; it needs no card
and has 3,000 shared credits/day across all free projects on an account, with a
published limit of 5 ordinary requests/s (map tiles cost 0.25 credit and have a
higher corresponding rate). Reverse geocoding costs 1 credit per request.
Admin static maps have a separate request fee plus rendered tiles. The published
daily limit is soft: requests may return HTTP 429; using a Free account without
billing does not create an automatic paid upgrade. Monitor per-key usage in
MyProjects, review daily statistics during initial rollout, and stay below quota.
No hard per-account app rate cap is claimed. Browser keys can be copied and
HTTP headers spoofed outside browsers, so restrictions are not a secret or
a substitute for quota monitoring; revoke/rotate on abuse. Do not add a card,
upgrade a plan, or use a server key in a VITE variable.

## User-owned account and two restricted public browser keys

1. Open https://myprojects.geoapify.com/ and sign in or register with the owner’s
   account. Create a Free project named TUX.
2. In API keys, create `TUX Menu production` and `TUX Admin production` separately.
   Set **Allowed HTTP referrers** to the respective exact production origin
   (regular expressions, if supported by the console):
   - Menu: `^https://tux-menu[.]vercel[.]app/$`
   - Admin: `^https://tuxcasheirnew-admin[.]vercel[.]app/$`
     Both browser integrations send only the origin URL as Referer. Ordinary image
     requests may omit Origin, so requiring Origin for the map keys is unsafe.
     For Menu reverse geocoder response CORS use the exact Menu origin if offered,
     but do not rely on CORS alone for access restriction. Do not use wildcard
     Vercel domains or unverified deployment URLs. If testing outside production,
     use a separate short-lived key restricted to the exact test origin.
3. No real key is checked in or pasted into messages, screenshots, logs or URLs
   shared outside the service setup. In Vercel Production environment variables:
   - `tux-menu`: `VITE_MENU_GEOAPIFY_API_KEY` = restricted Menu browser key
   - `tuxcasheirnew-admin`: `VITE_GEOAPIFY_API_KEY` = restricted Admin browser key
     These are browser-visible build-time values, so changing them needs a new build.
     No Supabase key, database migration, or server environment variable is required.
4. Production key setup is not Delivery activation. Public Delivery remains
   disabled, pickup works, and the separate release gate stays in force.
   Do not redeploy until separately approved.

## Acceptance and failure handling

Use a synthetic public location only, for example Tahrir Square
(30.0444, 31.2357). After a controlled build, in the actual permitted Menu origin
open an authenticated saved-address editor. Confirm no request until explicit
Detect my location or Choose location on map. Reverse Geocoding sends only
latitude, longitude, street result type, language, candidate limit and the restricted public key; no entered address,
name, phone, apartment, auth token or cookies. The map only requests visible area
tiles; it does not send address fields or the selected pin as a marker. The
customer sees linked provider/OSM attribution and privacy text before making the
request. The Admin static map uses linked attribution and a 640×360 raster with
default provider credits. Browser requests expose only the origin as referrer,
not account or callback URLs. Email and Google callback policies remain unchanged.

For actual smoke use a public landmark, not a customer's address; test the
approved origin and deny an unauthorized origin, verify HTTP 200+GeoJSON, tile
dimensions and visible credits. Do not print URLs that contain keys. A 429
returns a manual-entry notice, preserves coordinates and typed text and enforces
a cooldown (30 seconds minimum, up to 5 minutes for numeric Retry-After); no
background retries. Other failures/timeouts preserve coordinates and allow
manual street/building details. Both Operations and Menu request street-level candidates (type=street, limit=5) for Egyptian delivery pins. They accept only actual nearby Egyptian street features: maximum 60m with street/general confidence at least 0.65, at most 25m if the provider omits confidence. These are conservative application suggestion limits, not guaranteed provider accuracy. Structured street and locality are shown as approximate, not a building, POI, postcode or fabricated house number. A missing, distant or low-confidence result never replaces typed address data or changes the pin/zone. A nearby suburb/district response within 25m may provide a non-selectable area hint only, with manual street entry required. A separately configured legacy custom reverse endpoint may still return its formatted-only label as an approximate address, never over a customer-entered address. Direct Geoapify requests and richer responses with rejected quality metadata never use that legacy fallback. If GPS is unavailable, use the map to place the
pin. If both GPS and map fail, a delivery location cannot be invented; pickup
remains available. No GPS result changes existing saved coordinates without an
explicit customer action. Admin can always enter verified coordinates manually
or use a non-geographic manual fee zone when the provider fails.

Local synthetic test: `TEST_GEOAPIFY_BROWSER=1 npx playwright test -c playwright.menu-account.config.ts customer-account.e2e.ts`.
It intercepts provider calls and checks real rendered UI, HTTP shape, privacy,
429 behavior, map loading and manual fallback. It does not prove live provider
availability, key restrictions, actual real-address accuracy, or production
delivery activation.

Official: [Pricing](https://www.geoapify.com/pricing/),
[Key restrictions](https://myprojects.geoapify.com/help/api-keys/),
[Reverse geocoding](https://apidocs.geoapify.com/docs/geocoding/reverse-geocoding/),
[Static maps](https://apidocs.geoapify.com/docs/maps/static),
[Map tiles](https://apidocs.geoapify.com/docs/maps/map-tiles/).
