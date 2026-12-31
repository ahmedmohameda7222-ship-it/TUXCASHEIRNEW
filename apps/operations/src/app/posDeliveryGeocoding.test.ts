import { describe, expect, it } from 'vitest';
import {
  egyptAddressQueries,
  likelyPosAddressMatch,
  parsePosReverseAddress,
} from './PosDeliveryMap';

describe('Egyptian POS delivery address search', () => {
  it('preserves exact input, normalizes Arabic digits and falls back to the local road', () => {
    expect(egyptAddressQueries('٢٧ عمرات النور كورنيش النيل المعادي')).toEqual([
      '٢٧ عمرات النور كورنيش النيل المعادي',
      '27 عمرات النور كورنيش النيل المعادي',
      'كورنيش النيل المعادي',
    ]);
  });
  it('tries shorthand expansion and the street instead of only a generic district', () => {
    expect(egyptAddressQueries('ش الخمسين زهراء المعادي')).toContain('شارع الخمسين');
    expect(egyptAddressQueries('محور حسب الله الكفراوي زهراء المعادي')).toContain(
      'محور حسب الله الكفراوي',
    );
    expect(egyptAddressQueries('٢٧ عمارات النور، مجمع تجريبي، كورنيش النيل المعادي')).toContain(
      'كورنيش النيل المعادي',
    );
  });
  it('does not equate the wrong street or district with the requested location', () => {
    expect(likelyPosAddressMatch('شارع السعادة زهراء المعادي', 'شارع زهراء المعادي, مصر')).toBe(
      false,
    );
    expect(likelyPosAddressMatch('ش السعادة', 'شارع السعادة, حلوان, مصر')).toBe(true);
    expect(
      likelyPosAddressMatch(
        'عمارات النور المعادي',
        'عمارات النور الجديدة, مدينة نصر, القاهرة, مصر',
      ),
    ).toBe(false);
  });
  it('accepts Egyptian reverse responses only, including approximate distance', () => {
    expect(
      parsePosReverseAddress({
        features: [
          { properties: { country_code: 'eg', formatted: 'شارع الخمسين، مصر', distance: 83.4 } },
        ],
      }),
    ).toEqual({ label: 'شارع الخمسين، مصر', distance: 83 });
    expect(
      parsePosReverseAddress({
        features: [{ properties: { country_code: 'us', formatted: 'Wrong country' } }],
      }),
    ).toBeNull();
    expect(parsePosReverseAddress({ features: [] })).toBeNull();
  });
});
