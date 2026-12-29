import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import { openingHours } from '@/lib/opening-hours';

export function OpeningHours({ shop }: { shop: PublicCatalogShopV2 | null }) {
  const { days, exceptions } = openingHours(shop);
  if (!days) return <p>Opening hours not published</p>;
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

export function OpeningHoursSummary({ shop }: { shop: PublicCatalogShopV2 | null }) {
  return openingHours(shop).days ? (
    <a href="#footer-opening-hours">View opening hours</a>
  ) : (
    <span>Opening hours not published</span>
  );
}
