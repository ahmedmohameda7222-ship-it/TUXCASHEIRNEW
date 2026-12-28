import { describe, expect, it } from 'vitest';
import { approvedPhotoFor, heroPhoto } from './approved-photos';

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
