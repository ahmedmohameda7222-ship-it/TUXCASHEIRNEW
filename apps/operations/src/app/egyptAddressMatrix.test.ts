import { describe, expect, it } from 'vitest';
import { egyptAddressQueries, likelyPosAddressMatch } from './PosDeliveryMap';

// Public street/landmark names and hypothetical house-number format samples.
// These are deterministic search-plan regressions, NOT provider-coverage or GPS truth.
const addresses = [
  ['F01', 'شارع السعادة زهراء المعادي', 'street'],
  ['F02', 'ش السعادة المعادي الجديدة', 'street'],
  ['F03', 'Al Saadah Street, New Maadi, Cairo', 'street'],
  ['F04', 'شارع الخمسين زهراء المعادي', 'street'],
  ['F05', 'ش ٥٠ زهراء المعادي', 'street'],
  ['F06', 'Street 50, Zahraa El Maadi, Cairo', 'street'],
  ['F07', 'محور حسب الله الكفراوي زهراء المعادي', 'street'],
  ['F08', 'الطريق الدائري المعادي القاهرة', 'street'],
  ['F09', 'كارفور سيتي سنتر المعادي القاهرة', 'place'],
  ['F10', 'نادي وادي دجلة زهراء المعادي', 'place'],
  ['F11', 'الشطر الثاني زهراء المعادي', 'area'],
  ['F12', 'الشطر الثانى زهراء المعادى القاهرة', 'area'],
  ['F13', 'الشطر ٢ زهراء المعادي', 'area'],
  ['F14', 'الشطر الثالث زهراء المعادي', 'area'],
  ['F15', 'الشطر 3 زهراء المعادي', 'area'],
  ['F16', 'الشطر الرابع زهراء المعادي', 'area'],
  ['F17', 'الشطر ٤ زهراء المعادي', 'area'],
  ['F18', 'زهراء المعادي القاهرة مصر', 'area'],
  ['F19', 'مدينة المعراج المعادي القاهرة', 'area'],
  ['F20', 'المعادي الجديدة القاهرة مصر', 'area'],
  ['F21', 'معادي جراند سيتي القاهرة', 'place'],
  ['F22', 'بيتشو سيتي زهراء المعادي', 'place'],
  ['F23', 'كورنيش النيل المعادي القاهرة', 'street'],
  ['F24', 'طريق كورنيش النيل المعادي', 'street'],
  ['F25', 'Nile Corniche, Maadi, Cairo, Egypt', 'street'],
  ['F26', 'شارع 9 المعادي القاهرة', 'street'],
  ['F27', 'شارع ٩ المعادي', 'street'],
  ['F28', 'شارع 15 المعادي القاهرة', 'street'],
  ['F29', 'شارع النصر المعادي القاهرة', 'street'],
  ['F30', 'محطة مترو المعادي القاهرة', 'place'],
  ['F31', 'محطة مترو ثكنات المعادي', 'place'],
  ['F32', 'Maadi Grand Mall, Cairo, Egypt', 'place'],
  ['F33', 'شارع 257 المعادي القاهرة', 'street'],
  ['F34', '١٢ شارع ٩ المعادي القاهرة', 'format'],
  ['F35', '27 ش ٥٠ زهراء المعادي', 'format'],
] as const;
describe('35 Egyptian public street/area/compound query formats', () => {
  it.each(addresses)('%s keeps original query and bounds its fallback plan', (_id, address) => {
    const queries = egyptAddressQueries(address);
    expect(queries[0]).toBe(address);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.length).toBeLessThanOrEqual(4);
    expect(new Set(queries).size).toBe(queries.length);
    expect(queries.every((q) => q.trim() === q && q.length >= 3)).toBe(true);
    expect(likelyPosAddressMatch(address, 'Cairo, Egypt')).toBe(false);
  });
});
