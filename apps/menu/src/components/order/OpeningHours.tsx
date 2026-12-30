import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import { openingHours } from '@/lib/opening-hours';

export function OpeningHours({
  shop,
  loading = false,
}: {
  shop: PublicCatalogShopV2 | null;
  loading?: boolean;
}) {
  const { days, exceptions } = openingHours(shop);
  if (!days) return <p>{loading ? 'Loading opening hours…' : 'Opening hours unavailable'}</p>;
  return (
    <>
      <ul className="opening-hours" aria-label="Opening hours" role="list">
        {days.map(({ day, label }) => (
          <li key={day}>
            <span>{day}</span>
            <span>{label}</span>
          </li>
        ))}
      </ul>
      {exceptions.length > 0 && (
        <>
          <p className="special-hours-title">Special opening hours</p>
          <ul
            className="opening-hours special-hours"
            aria-label="Special opening hours"
            role="list"
          >
            {exceptions.map(({ date, label }) => (
              <li key={date}>
                <span>{date}</span>
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function OpeningHoursSummary({
  shop,
  loading = false,
}: {
  shop: PublicCatalogShopV2 | null;
  loading?: boolean;
}) {
  return openingHours(shop).days ? (
    <a href="#footer-opening-hours">View opening hours</a>
  ) : (
    <span>{loading ? 'Loading opening hours…' : 'Opening hours unavailable'}</span>
  );
}
