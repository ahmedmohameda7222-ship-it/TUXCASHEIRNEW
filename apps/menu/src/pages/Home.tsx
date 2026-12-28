import { useEffect, useMemo, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import truckImg from '@assets/TUX-Caravan.jpg';
import { useMenu } from '@/context/MenuContext';
import { ProductOrderCard } from '@/components/order/ProductOrderCard';
import { NavLink } from '@/components/NavLink';
import { heroPhoto } from '@/lib/approved-photos';
import { STORE_HOURS, storeContact } from '@/lib/menu-presentation';

const preferredFeaturedIds = [
  '105132ac-a954-5eb6-88cd-48638f660b37',
  'cd450b18-1e33-53ad-8c03-aa60ac6a4b2b',
  '91cc63aa-d5f5-5c96-a2c6-3fb31d27d6a8',
];
function FeaturedMenu() {
  const { products, sections, extrasByProduct, loading } = useMenu();
  const railRef = useRef<HTMLDivElement>(null);
  const available = useMemo(
    () =>
      products.filter(
        (product) =>
          product.is_active &&
          product.price_minor > 0 &&
          sections.some(
            (section) =>
              section.id === product.section_id && section.slug !== 'extras' && section.is_active,
          ),
      ),
    [products, sections],
  );
  const bestSellers = available.filter((product) => product.is_best_seller);
  const items = bestSellers.length
    ? bestSellers
    : preferredFeaturedIds
        .map((id) => available.find((p) => p.id === id))
        .filter((p) => p !== undefined);
  const selected = items.length ? items : available.slice(0, 3);
  const signature = selected.map((p) => p.id).join(',');
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || selected.length < 2) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0,
      last = 0,
      position = 0,
      cycle = 0;
    rail.scrollLeft = 0;
    let active = true;
    const step = (now: number) => {
      if (!active) return;
      const repeat = rail.children[selected.length] as HTMLElement | undefined;
      if (repeat && rail.offsetWidth) {
        const nextCycle = repeat.offsetLeft - (rail.children[0] as HTMLElement).offsetLeft;
        if (nextCycle !== cycle) {
          cycle = nextCycle;
          position = cycle > 0 ? rail.scrollLeft % cycle : 0;
        }
        if (
          last &&
          cycle > 0 &&
          !motion.matches &&
          !document.hidden &&
          !document.querySelector('dialog[open]')
        ) {
          position = (position + Math.min(now - last, 60) * 0.043) % cycle;
          rail.scrollLeft = position;
        } else if (motion.matches) position = cycle > 0 ? rail.scrollLeft % cycle : 0;
      }
      last = now;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      active = false;
      cancelAnimationFrame(raf);
    };
  }, [signature, selected.length]);
  if (loading && !selected.length)
    return (
      <section className="featured" aria-label="Loading featured menu">
        <h2>Featured menu</h2>
        <div className="feature-grid skeleton-rail" aria-busy="true">
          <div />
          <div />
          <div />
        </div>
      </section>
    );
  if (!selected.length) return null;
  const repeats = selected.length > 1 ? 3 : 1;
  return (
    <section className="featured">
      <div className="featured-head">
        <h2>{bestSellers.length ? 'Best sellers' : 'Featured menu'}</h2>
      </div>
      <div
        className={`feature-grid${selected.length === 1 ? ' one-feature' : ''}`}
        ref={railRef}
        aria-label="Featured menu"
      >
        {Array.from({ length: repeats }, (_, repeat) =>
          selected.map((item) => (
            <ProductOrderCard
              key={`${repeat}:${item.id}`}
              product={item}
              extras={extrasByProduct[item.id]}
              featured
              bestSeller={bestSellers.length > 0}
            />
          )),
        )}
      </div>
    </section>
  );
}
export default function Home() {
  const { shop } = useMenu();
  const contact = storeContact(shop);
  useEffect(() => {
    document.title = 'TUX | Burgers Worth the Chase';
  }, []);
  return (
    <div data-page="home">
      <section
        className="brand-hero"
        aria-label="TUXIFY Double burger"
        style={{ backgroundImage: `url(${heroPhoto})` }}
      >
        <div className="brand-hero__content shell">
          <div className="brand-hero__copy">
            <h1>
              Burgers worth
              <br />
              the chase.
            </h1>
            <p>Smashed burgers and bold sauces. Order online for pickup at TUX.</p>
            <NavLink href="/menu" className="primary">
              Explore our menu <ArrowRight size={17} aria-hidden="true" />
            </NavLink>
          </div>
        </div>
      </section>
      <div className="shell home-shell">
        <FeaturedMenu />
        <section className="store-section">
          <div className="store-photo">
            <img
              src={truckImg}
              alt="TUX food caravan in Zahraa El-Maadi"
              loading="lazy"
              decoding="async"
              fetchPriority="low"
            />
          </div>
          <div className="store-content">
            <span className="section-kicker">Find us</span>
            <h2>See you at TUX.</h2>
            <div className="store-details">
              <div>
                <strong>Location</strong>
                <span>{contact.address}</span>
              </div>
              <div>
                <strong>Opening hours</strong>
                <span>{STORE_HOURS}</span>
              </div>
              <div>
                <strong>Contact</strong>
                <a href={`tel:${contact.phone}`}>{contact.displayPhone}</a>
              </div>
            </div>
            <div className="store-actions">
              <a
                className="primary"
                href={contact.directions}
                target="_blank"
                rel="noopener noreferrer"
              >
                Get directions
              </a>
              <a
                className="outline"
                href={`https://wa.me/${contact.whatsapp}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                WhatsApp
              </a>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
