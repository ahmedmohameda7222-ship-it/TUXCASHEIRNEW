import { describe, expect, it } from 'vitest';
import { selectEgyptReverseArea, selectEgyptReverseStreet } from './egyptReverseStreet';

const result = (properties: Record<string, unknown> = {}) => ({
  country_code: 'eg',
  result_type: 'street',
  street: 'شارع السعادة',
  district: 'المعادي الجديدة',
  city: 'حلوان',
  state: 'القاهرة',
  country: 'مصر',
  distance: 14,
  ...properties,
});
const features = (...rows: unknown[]) => ({ features: rows.map((properties) => ({ properties })) });

describe('Egypt reverse street confidence and feature semantics', () => {
  it('accepts the exact observed Geoapify JSON street result with no confidence field, ignoring representative centroid', () => {
    expect(
      selectEgyptReverseStreet({
        results: [
          result({
            name: 'شارع السعادة',
            lat: 29.9777072,
            lon: 31.3293632,
            distance: 14.002738238052853,
            formatted: 'شارع السعادة, حلوان, 11771, مصر',
            rank: { importance: 0.05341293736171508, popularity: 4.0722906152308225 },
          }),
        ],
      }),
    ).toEqual({ label: 'شارع السعادة, المعادي الجديدة, حلوان, القاهرة, مصر', distance: 14 });
  });
  it('never promotes a building or amenity or district as a usable precise street', () => {
    expect(
      selectEgyptReverseStreet(
        features(
          result({ result_type: 'building', distance: 0 }),
          result({ result_type: 'amenity', distance: 2 }),
          result({ result_type: 'district', distance: 4 }),
        ),
      ),
    ).toBeNull();
  });
  it('selects nearest reliable street even if first candidate far or another country', () => {
    expect(
      selectEgyptReverseStreet(
        features(
          result({ distance: 285, rank: { confidence: 1 } }),
          result({ country_code: 'us', distance: 0 }),
          result({ street: 'شارع آخر', distance: 50, rank: { confidence_street_level: 0.9 } }),
          result({ distance: 14 }),
        ),
      ),
    ).toMatchObject({ label: 'شارع السعادة, المعادي الجديدة, حلوان, القاهرة, مصر', distance: 14 });
  });
  it('strips house-number zero, excludes house and POI formatted values, and deduplicates genuine locality', () => {
    expect(
      selectEgyptReverseStreet(
        features(
          result({
            street: '٠ شارع السعادة',
            name: 'Wrong POI',
            housenumber: '0',
            district: 'القاهرة',
            city: 'القاهرة',
            postcode: '4236044',
            formatted: '0 Wrong POI',
          }),
        ),
      ),
    ).toEqual({ label: 'شارع السعادة, القاهرة, مصر', distance: 14 });
  });
  it('uses the observed near Bitcho City suburb only as a non-street area hint', () => {
    const payload = {
      results: [
        {
          country_code: 'eg',
          result_type: 'suburb',
          suburb: 'بيتشو سيتى',
          district: 'المعادي الجديدة',
          city: 'حلوان',
          state: 'القاهرة',
          country: 'مصر',
          distance: 5.925272559149686,
          formatted: 'بيتشو سيتى, حلوان, 11771, مصر',
        },
      ],
    };
    expect(selectEgyptReverseStreet(payload)).toBeNull();
    expect(selectEgyptReverseArea(payload)).toEqual({
      label: 'بيتشو سيتى, المعادي الجديدة, حلوان, القاهرة, مصر',
      distance: 6,
    });
    expect(
      selectEgyptReverseArea(
        features(result({ result_type: 'building', suburb: 'Wrong compound', distance: 0 })),
      ),
    ).toBeNull();
    expect(
      selectEgyptReverseArea(
        features(result({ result_type: 'suburb', suburb: 'Far compound', distance: 285 })),
      ),
    ).toBeNull();
    expect(
      selectEgyptReverseArea(features(result({ result_type: 'city', city: 'Cairo', distance: 0 }))),
    ).toBeNull();
  });
  it('rejects the Grand Mall representative-pin adjacent street with no confidence and 34.6m distance', () => {
    expect(
      selectEgyptReverseStreet({
        results: [
          result({
            street: 'شارع 250',
            distance: 34.59971967829938,
            rank: { importance: 0.0534, popularity: 4.401 },
          }),
        ],
      }),
    ).toBeNull();
  });
  it('requires an explicit structured street field instead of relying on a feature name', () => {
    expect(
      selectEgyptReverseStreet(features(result({ street: undefined, name: 'Street 50' }))),
    ).toBeNull();
    expect(selectEgyptReverseStreet(features(result({ street: undefined, name: '0' })))).toBeNull();
  });
  it('allows only documented close distances and refuses explicit invalid/low confidence', () => {
    for (const p of [
      result({ distance: 25.01 }),
      result({ distance: 60.01, rank: { confidence: 0.99 } }),
      result({ distance: 1, rank: { confidence_street_level: 0.4 } }),
      result({ distance: 1, rank: { confidence: 1.5 } }),
      result({ distance: 1, rank: { confidence: '0.9' } }),
      result({ distance: -1 }),
      result({ distance: undefined }),
      result({ distance: Infinity }),
    ])
      expect(selectEgyptReverseStreet(features(p))).toBeNull();
    expect(selectEgyptReverseStreet(features(result({ distance: 25 })))).not.toBeNull();
    expect(
      selectEgyptReverseStreet(
        features(result({ distance: 60, rank: { confidence_street_level: 0.65 } })),
      ),
    ).not.toBeNull();
  });
});
