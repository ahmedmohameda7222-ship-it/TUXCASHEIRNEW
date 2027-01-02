/** Geoapify documented reverse geocoding returns the nearest mapped feature,
 * not necessarily the building or road at the selected point. These are our
 * conservative suggestion thresholds, not a provider accuracy guarantee.
 * https://apidocs.geoapify.com/docs/geocoding/reverse-geocoding/
 */
export const EGYPT_REVERSE_STREET_LIMIT = '5';
const MAX_DISTANCE_METRES = 60;
const NO_CONFIDENCE_MAX_METRES = 25;
const MIN_STREET_CONFIDENCE = 0.65;

export type EgyptReverseStreet = { readonly label: string; readonly distance: number };
export type EgyptReverseArea = { readonly label: string; readonly distance: number };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function streetName(value: unknown): string {
  // Placeholder house number zero is not an address. Never include a POI,
  // formatted label, house number, or postcode in a generated street suggestion.
  const text = clean(value).replace(/^[0٠۰]+[\s،,]+/u, '');
  return /\p{L}/u.test(text) ? text : '';
}

function confidence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function normalizedText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{Mark}\u0640]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/ى/gu, 'ي')
    .replace(/ة/gu, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function localityComponents(p: Record<string, unknown>, street: string): string[] {
  // District (e.g. New Maadi) is often absent from Geoapify's formatted
  // address even when present in the structured response. Keep it alongside
  // the city/state supplied by the provider; never replace it with a guess.
  const components = [
    street,
    clean(p.suburb),
    clean(p.district),
    clean(p.city) || clean(p.county),
    clean(p.state),
    clean(p.country),
  ];
  const seen = new Set<string>();
  return components.filter((part) => {
    const key = normalizedText(part);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function reverseRows(raw: unknown): unknown[] {
  const root = record(raw);
  if (!root) return [];
  return Array.isArray(root.features)
    ? root.features.map((feature) => record(feature)?.properties)
    : Array.isArray(root.results)
      ? root.results
      : [];
}

/** Accept only actual Egyptian street results with close documented provider
 * distance. A street's representative lat/lon may be its centroid, so do not
 * substitute point-to-centroid distance for the provider's feature distance.
 * Geoapify can omit rank confidence on legitimate reverse street results;
 * those receive the stricter 25m guard. Explicit invalid/low confidence fails
 * closed. Search all candidates, closest first, not the first response row.
 */
export function selectEgyptReverseStreet(raw: unknown): EgyptReverseStreet | null {
  const rows = reverseRows(raw);
  const candidates: { label: string; distance: number; certainty: number }[] = [];
  for (const rawRow of rows.slice(0, 20)) {
    const p = record(rawRow);
    if (!p || clean(p.country_code).toLowerCase() !== 'eg' || p.result_type !== 'street') continue;
    const street = streetName(p.street);
    const distance = p.distance;
    if (!street || typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0)
      continue;
    const rank = record(p.rank);
    const rawConfidence = rank?.confidence_street_level ?? rank?.confidence;
    const certainty = confidence(rawConfidence);
    if (rawConfidence !== undefined && certainty === undefined) continue;
    if (certainty !== undefined && certainty < MIN_STREET_CONFIDENCE) continue;
    if (distance > (certainty === undefined ? NO_CONFIDENCE_MAX_METRES : MAX_DISTANCE_METRES))
      continue;
    candidates.push({
      label: localityComponents(p, street).join(', '),
      distance,
      certainty: certainty ?? 0,
    });
  }
  candidates.sort(
    (a, b) =>
      a.distance - b.distance || b.certainty - a.certainty || a.label.localeCompare(b.label),
  );
  const result = candidates[0];
  return result ? { label: result.label, distance: Math.round(result.distance) } : null;
}

/** A street-level request sometimes returns an actual suburb/district fallback,
 * even at a very small distance. Expose a clearly non-selectable locality hint
 * only; never use this result to fill an address or move the pin. */
export function selectEgyptReverseArea(raw: unknown): EgyptReverseArea | null {
  const candidates: EgyptReverseArea[] = [];
  for (const rawRow of reverseRows(raw).slice(0, 20)) {
    const p = record(rawRow);
    if (!p || clean(p.country_code).toLowerCase() !== 'eg') continue;
    if (p.result_type !== 'suburb' && p.result_type !== 'district') continue;
    const area = clean(p.result_type === 'suburb' ? p.suburb : p.district);
    const distance = p.distance;
    if (
      !/\p{L}/u.test(area) ||
      typeof distance !== 'number' ||
      !Number.isFinite(distance) ||
      distance < 0 ||
      distance > NO_CONFIDENCE_MAX_METRES
    )
      continue;
    const rank = record(p.rank);
    const rawConfidence = rank?.confidence_city_level ?? rank?.confidence;
    const certainty = confidence(rawConfidence);
    if (
      rawConfidence !== undefined &&
      (certainty === undefined || certainty < MIN_STREET_CONFIDENCE)
    )
      continue;
    candidates.push({ label: localityComponents(p, area).join(', '), distance });
  }
  candidates.sort((a, b) => a.distance - b.distance || a.label.localeCompare(b.label));
  const result = candidates[0];
  return result ? { label: result.label, distance: Math.round(result.distance) } : null;
}
