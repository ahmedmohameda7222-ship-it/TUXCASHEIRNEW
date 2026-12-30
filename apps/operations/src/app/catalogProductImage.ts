// Persisted catalog products carry Storage object keys, not a browser URL.
// This resolves at presentation time only; the synchronized snapshot is unchanged.
const PUBLIC_BUCKET = '/storage/v1/object/public/catalog-product-images/';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LEGACY_KEY = new RegExp(`^(${UUID})/(${UUID})\\.(png|jpg|jpeg|webp|avif)$`, 'i');
const PRODUCT_KEY = new RegExp(
  `^(${UUID})/(${UUID})/(${UUID})/(${UUID})\\.(png|jpg|webp|avif)$`,
  'i',
);

declare const __TUX_CATALOG_IMAGE_ORIGIN__: string | null;

export function validatedCatalogImageOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() !== value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      !/^https:\/\/[a-z0-9.-]+\/?$/i.test(value)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

// Add the exact approved project to the existing image policy without
// replacing unrelated sources such as the delivery map tile host.
export function applyCatalogProductImageCsp(html: string, configuredOrigin: unknown): string {
  const origin = validatedCatalogImageOrigin(configuredOrigin);
  if (!origin) return html;
  const imageDirective = /(?<=[";]\s*)img-src\s+([^;"]+);/;
  if (!imageDirective.test(html)) throw new Error('Public Catalog CSP image directive is missing.');
  return html.replace(imageDirective, (directive, sources: string) =>
    sources.split(/\s+/).includes(origin) ? directive : `img-src ${sources.trimEnd()} ${origin};`,
  );
}

export function resolveCatalogProductImageUrl(
  product: { readonly id: string; readonly shopId: string; readonly imageKey: string | null },
  configuredOrigin: string | null = typeof __TUX_CATALOG_IMAGE_ORIGIN__ === 'undefined'
    ? null
    : __TUX_CATALOG_IMAGE_ORIGIN__,
): string | null {
  const origin = validatedCatalogImageOrigin(configuredOrigin);
  if (!origin || !product.imageKey) return null;
  const prefix = `${origin}${PUBLIC_BUCKET}`;
  // Previously materialized URLs remain valid only if they target the same bucket and scope.
  const key = product.imageKey.startsWith(prefix)
    ? product.imageKey.slice(prefix.length)
    : product.imageKey;
  const legacy = LEGACY_KEY.exec(key);
  const scoped = PRODUCT_KEY.exec(key);
  const shop = product.shopId.toLowerCase();
  if (
    legacy?.[1]?.toLowerCase() !== shop &&
    (scoped?.[2]?.toLowerCase() !== shop || scoped?.[3]?.toLowerCase() !== product.id.toLowerCase())
  )
    return null;
  return prefix + key;
}
