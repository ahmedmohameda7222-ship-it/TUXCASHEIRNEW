import { describe, expect, it } from 'vitest';
import { approvedPhotoFor, approvedPhotoSourcesFor, heroPhoto } from './approved-photos';

describe('approved TUX photo identity', () => {
  it('uses the exact TUXIFY Double identity, not a generic slug match', () => {
    expect(
      approvedPhotoFor({ id: '352b11c1-16be-5ef3-99fc-f7f4e597d75d', slug: 'double-tuxify' }),
    ).toBe(heroPhoto);
    expect(approvedPhotoFor({ id: 'unknown', slug: 'double-tuxify' })).toBeUndefined();
  });
  it('honors a published catalog image over the bundled editorial fallback', () => {
    expect(
      approvedPhotoFor({
        id: '352b11c1-16be-5ef3-99fc-f7f4e597d75d',
        slug: 'double-tuxify',
        image_url: 'https://example.test/actual.jpg',
      }),
    ).toBe('https://example.test/actual.jpg');
  });
});

describe('product photo transport choice', () => {
  const product = { id: '105132ac-a954-5eb6-88cd-48638f660b37', slug: 'double-tux-burger' };
  it('offers the same approved product in WebP with its original JPEG fallback', () => {
    const result = approvedPhotoSourcesFor(product);
    expect(result).toMatchObject({
      jpeg: approvedPhotoFor(product),
      webp: expect.stringMatching(/\.webp(?:\?|$)/),
    });
  });
  it('never substitutes an editorial source for a published catalog URL', () => {
    const image_url = 'https://example.test/actual.jpg';
    expect(approvedPhotoSourcesFor({ ...product, image_url })).toEqual({ jpeg: image_url });
  });
  it('does not resolve an editorial photo if the id or slug is different', () => {
    expect(approvedPhotoSourcesFor({ ...product, slug: 'unknown' })).toBeUndefined();
    expect(approvedPhotoSourcesFor({ ...product, id: 'unknown' })).toBeUndefined();
  });
});
