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
    const cards = rail.querySelectorAll<HTMLElement>(':scope > [data-product]');
    const first = cards[0];
    const repeat = cards[selected.length];
    if (!first || !repeat) return;

    const resumeDelayMs = 1500;
    let raf = 0;
    let last = 0;
    let position = 0;
    let previousScroll = 0;
    let cycle = 0;
    let resumeAt = 0;
    let suppressClick = false;
    let touchHeld = false;
    let touchOrigin: { id: number; x: number; y: number } | null = null;
    let drag: {
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      moved: boolean;
    } | null = null;

    // Keep an identical cycle on either side of the visible window, so the
    // wrap never changes which products are visible when swiping either way.
    const normalize = (value: number) =>
      cycle > 0 ? cycle + (((value % cycle) + cycle) % cycle) : value;
    const write = (value: number) => {
      position = normalize(value);
      rail.scrollLeft = position;
      previousScroll = rail.scrollLeft;
    };
    const pause = () => {
      resumeAt = performance.now() + resumeDelayMs;
    };
    const inDialog = (event: Event) =>
      event.target instanceof Element && Boolean(event.target.closest('dialog'));

    const pointerDown = (event: PointerEvent) => {
      // Touch scrolling is native, including Safari's momentum and vertical
      // gesture arbitration. Pointer capture is exclusively for mouse/pen drag.
      if (
        event.pointerType === 'touch' ||
        !event.isPrimary ||
        event.button !== 0 ||
        drag ||
        touchHeld ||
        inDialog(event)
      )
        return;
      suppressClick = false;
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        moved: false,
      };
      position = rail.scrollLeft;
    };
    const pointerMove = (event: PointerEvent) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (!drag.moved) {
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (Math.abs(dx) < 6 || Math.abs(dx) <= Math.abs(dy)) return;
        drag.moved = true;
        suppressClick = true;
        rail.classList.add('is-dragging');
        rail.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      write(rail.scrollLeft + drag.lastX - event.clientX);
      drag.lastX = event.clientX;
    };
    const finishDrag = (event: PointerEvent) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      drag = null;
      rail.classList.remove('is-dragging');
      if (rail.hasPointerCapture(event.pointerId)) rail.releasePointerCapture(event.pointerId);
      position = rail.scrollLeft;
      pause();
    };
    const touchStart = (event: TouchEvent) => {
      if (inDialog(event)) return;
      touchHeld = true;
      suppressClick = false;
      const firstTouch = event.touches.length === 1 ? event.touches[0] : undefined;
      touchOrigin = firstTouch
        ? { id: firstTouch.identifier, x: firstTouch.clientX, y: firstTouch.clientY }
        : null;
      pause();
    };
    const touchMove = (event: TouchEvent) => {
      if (!touchHeld) return;
      // Do not preventDefault or write scrollLeft during a native gesture.
      // Suppress a synthetic product click after a horizontal swipe only.
      const current =
        touchOrigin &&
        Array.from(event.touches).find((touch) => touch.identifier === touchOrigin?.id);
      if (current && touchOrigin) {
        const dx = Math.abs(current.clientX - touchOrigin.x),
          dy = Math.abs(current.clientY - touchOrigin.y);
        if (dx >= 6 && dx > dy) suppressClick = true;
      }
      pause();
    };
    const touchFinish = (event: TouchEvent) => {
      if (!touchHeld || event.touches.length > 0) return;
      touchHeld = false;
      touchOrigin = null;
      position = rail.scrollLeft;
      pause();
    };
    const preventDragClick = (event: MouseEvent) => {
      if (suppressClick && event.detail > 0) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      }
    };
    const preventNativeDrag = (event: Event) => {
      if (!inDialog(event)) event.preventDefault();
    };
    const wheel = (event: WheelEvent) => {
      if (!inDialog(event) && (event.deltaX !== 0 || event.shiftKey)) pause();
    };

    rail.addEventListener('pointerdown', pointerDown);
    rail.addEventListener('touchstart', touchStart, { passive: true });
    rail.addEventListener('touchmove', touchMove, { passive: true });
    window.addEventListener('touchend', touchFinish, { passive: true });
    window.addEventListener('touchcancel', touchFinish, { passive: true });
    window.addEventListener('pointermove', pointerMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    rail.addEventListener('click', preventDragClick, true);
    rail.addEventListener('dragstart', preventNativeDrag);
    rail.addEventListener('wheel', wheel, { passive: true });

    const step = (now: number) => {
      const nextCycle = repeat.offsetLeft - first.offsetLeft;
      if (nextCycle > 0 && rail.clientWidth > 0) {
        if (nextCycle !== cycle) {
          cycle = nextCycle;
          write(rail.scrollLeft);
        }
        // Native trackpad or keyboard scrolling must become the new position,
        // rather than being overwritten by the auto-scroll accumulator.
        if (rail.scrollLeft !== previousScroll) {
          position = rail.scrollLeft;
          previousScroll = position;
          pause();
        }
        const focused = document.activeElement;
        const keyboardFocus =
          focused instanceof HTMLElement &&
          rail.contains(focused) &&
          focused.matches(':focus-visible');
        if (
          last &&
          !drag &&
          !touchHeld &&
          now >= resumeAt &&
          !keyboardFocus &&
          !document.hidden &&
          !document.querySelector('dialog[open]')
        ) {
          // Native inertial scroll updates resumeAt until it settles. Only
          // then wrap to the identical middle cycle; do not fight momentum.
          if (!motion.matches) write(position + Math.min(now - last, 60) * 0.043);
          else if (position < cycle || position >= cycle * 2) write(position);
        }
      }
      last = now;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      rail.classList.remove('is-dragging');
      rail.removeEventListener('pointerdown', pointerDown);
      rail.removeEventListener('touchstart', touchStart);
      rail.removeEventListener('touchmove', touchMove);
      window.removeEventListener('touchend', touchFinish);
      window.removeEventListener('touchcancel', touchFinish);
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      rail.removeEventListener('click', preventDragClick, true);
      rail.removeEventListener('dragstart', preventNativeDrag);
      rail.removeEventListener('wheel', wheel);
    };
  }, [signature, selected.length]);
  if (loading && !selected.length)
    return (
      <section className="featured" aria-label="Loading menu highlights">
        <h2>Menu highlights</h2>
        <div className="feature-grid skeleton-rail" aria-busy="true">
          <div />
          <div />
          <div />
        </div>
      </section>
    );
  if (!selected.length) return null;
  // Desktop displays up to four cards. Small collections need enough copies
  // to wrap in either direction without hitting the physical scroll boundary.
  const repeats = selected.length > 1 ? 2 + Math.ceil(4 / selected.length) : 1;
  const heading = bestSellers.length ? 'Best Sellers' : 'Menu highlights';
  return (
    <section className="featured">
      <div className="featured-head">
        <h2>{heading}</h2>
      </div>
      <div
        className={`feature-grid${selected.length === 1 ? ' one-feature' : ''}`}
        ref={railRef}
        aria-label={heading}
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
