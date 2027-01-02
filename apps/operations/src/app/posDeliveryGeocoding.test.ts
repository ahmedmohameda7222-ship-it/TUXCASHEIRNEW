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
  it('picks the real nearby street rather than the first distant building (Maadi regression)', () => {
    expect(
      parsePosReverseAddress({
        features: [
          {
            properties: {
              country_code: 'eg',
              result_type: 'building',
              formatted: '0 بيتشو سيتي، حلوان، 4236044، مصر',
              distance: 285,
              housenumber: '0',
            },
          },
          {
            properties: {
              country_code: 'eg',
              result_type: 'street',
              street: 'شارع السعادة',
              district: 'المعادي الجديدة',
              city: 'حلوان',
              state: 'القاهرة',
              country: 'مصر',
              formatted: 'شارع السعادة, حلوان, 11771, مصر',
              distance: 14.002738238052853,
              rank: { importance: 0.0534, popularity: 4.07 },
            },
          },
        ],
      }),
    ).toEqual({ label: 'شارع السعادة, المعادي الجديدة, حلوان, القاهرة, مصر', distance: 14 });
  });
  it('rejects wrong country, remote or unreliable streets, and missing metadata', () => {
    for (const properties of [
      { country_code: 'us', result_type: 'street', street: 'Wrong country', distance: 1 },
      { country_code: 'eg', result_type: 'building', street: 'Wrong compound', distance: 1 },
      {
        country_code: 'eg',
        result_type: 'street',
        street: 'Far road',
        distance: 285,
        rank: { confidence: 1 },
      },
      {
        country_code: 'eg',
        result_type: 'street',
        street: 'Weak road',
        distance: 12,
        rank: { confidence_street_level: 0.2 },
      },
      { country_code: 'eg', result_type: 'street', formatted: '0 بيتشو سيتى', distance: 12 },
      { country_code: 'eg', result_type: 'street', street: '0', distance: 12 },
      { country_code: 'eg', result_type: 'street', street: 'Unknown distance' },
    ])
      expect(parsePosReverseAddress({ features: [{ properties }] })).toBeNull();
    expect(parsePosReverseAddress({ features: [] })).toBeNull();
  });
});
