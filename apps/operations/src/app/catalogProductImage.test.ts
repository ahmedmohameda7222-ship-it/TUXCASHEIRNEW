import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyCatalogProductImageCsp,
  resolveCatalogProductImageUrl,
  validatedCatalogImageOrigin,
} from './catalogProductImage';

const origin = 'https://project.supabase.co';
const shopId = 'c5579c9a-b2f2-5aa2-b1ed-a3a9b2492b46';
const id = '105132ac-a954-5eb6-88cd-48638f660b37';
const business = '00000000-0000-4000-8000-000000000001';
const file = 'c6af2670-0aac-41d9-b8d9-819473b44246.jpg';
const key = `${business}/${shopId}/${id}/${file}`;
const root = `${origin}/storage/v1/object/public/catalog-product-images/`;
const resolve = (imageKey: string | null, base: string | null = origin) =>
  resolveCatalogProductImageUrl({ id, shopId, imageKey }, base);

describe('catalog product photos', () => {
  it('resolves new and legacy scoped keys to exactly the public Catalog bucket', () => {
    expect(resolve(key)).toBe(root + key);
    expect(resolve(`${shopId}/${file}`)).toBe(root + `${shopId}/${file}`);
    expect(resolve(root + key)).toBe(root + key);
  });
  it('does not convert the persisted image key or require a network request', () => {
    const product = Object.freeze({ id, shopId, imageKey: key });
    expect(resolveCatalogProductImageUrl(product, origin)).toBe(root + key);
    expect(product.imageKey).toBe(key);
  });
  it('never sends requests for invalid, cross-shop, cross-product or arbitrary URLs', () => {
    const invalid = [
      null,
      '',
      '../../evil.png',
      'javascript:alert(1)',
      'data:image/png;base64,abc',
      `https://evil.example/storage/v1/object/public/catalog-product-images/${key}`,
      `${root}${key}?token=bad`,
      `${root}${key}#fragment`,
      `${origin}/storage/v1/object/sign/catalog-product-images/${key}`,
      `${business}/${id}/${id}/${file}`,
      `${business}/${shopId}/${business}/${file}`,
      `${business}/${shopId}/${id}/${file}.svg`,
      `${shopId}/%2E%2E/${file}`,
    ];
    for (const candidate of invalid) expect(resolve(candidate)).toBeNull();
    expect(resolve(key, null)).toBeNull();
  });
  it('preserves the map image authority and appends exactly the trusted Catalog origin', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const original = html.match(/img-src [^;]+;/)?.[0];
    expect(original).toContain('https://maps.geoapify.com');
    const result = applyCatalogProductImageCsp(html, origin);
    const expected = original!.replace(/;$/, ` ${origin};`);
    expect(result).toBe(html.replace(original!, expected));
    expect(applyCatalogProductImageCsp(result, origin)).toBe(result);
    expect(applyCatalogProductImageCsp(html, 'https://evil.example/extra')).toBe(html);
    expect(() => applyCatalogProductImageCsp('<html/>', origin)).toThrow('CSP image directive');
  });
  it('accepts only a configured plain HTTPS origin', () => {
    expect(validatedCatalogImageOrigin(`${origin}/`)).toBe(origin);
    for (const value of [
      undefined,
      'http://example.test',
      `${origin}/path`,
      `${origin}?x=1`,
      'https://u:p@project.supabase.co',
      `${origin}#x`,
      'https://example.test:7777',
    ]) {
      expect(validatedCatalogImageOrigin(value)).toBeNull();
    }
  });
});
