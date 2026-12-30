import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useMenu } from '@/context/MenuContext';
import { ProductOrderCard } from '@/components/order/ProductOrderCard';
import { RestaurantInfo } from '@/components/order/RestaurantInfo';
import { DesktopBag } from '@/components/order/DesktopBag';
import { getOrderProductElementId, isOrderProductElementId } from '@/lib/product-routes';
import { CHECKING_MENU_AVAILABILITY, orderingStatus } from '@/lib/menu-presentation';
import { OpeningHoursSummary } from '@/components/order/OpeningHours';

export default function OrderNow({
  initialCategorySlug,
  family,
}: { initialCategorySlug?: string; family?: string | null } = {}) {
  const { sections, products, extrasByProduct, loading, error, checkoutPolicy, shop } = useMenu();
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [familyFilter, setFamilyFilter] = useState(family);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState('');
  const appliedHash = useRef<string | null>(null);
  const menuSections = useMemo(
    () =>
      sections
        .filter((section) => section.is_active && section.slug !== 'extras')
        .sort((a, b) => a.sort_order - b.sort_order),
    [sections],
  );
  useEffect(() => {
    document.title = 'TUX | Our menu';
  }, []);
  const routeCategory = menuSections.find(
    (item) =>
      item.slug === initialCategorySlug ||
      item.id === initialCategorySlug ||
      (initialCategorySlug === 'combo' && item.slug === 'combos'),
  )?.id;
  const activeCategory =
    selectedCategory &&
    (selectedCategory === 'all' || menuSections.some((item) => item.id === selectedCategory))
      ? selectedCategory
      : (routeCategory ?? 'all');
  const selectCategory = (id: string) => {
    appliedHash.current = window.location.hash;
    setSelectedCategory(id);
    setFamilyFilter(null);
    setTarget('');
  };
  useEffect(() => {
    const apply = () => {
      const hash = window.location.hash;
      if (appliedHash.current === hash) return;
      const id = hash.slice(1);
      if (!isOrderProductElementId(id)) return;
      const product = products.find((item) => getOrderProductElementId(item.id) === id);
      if (!product) return;
      appliedHash.current = hash;
      setQuery('');
      setSelectedCategory(product.section_id);
      setFamilyFilter(null);
      setTarget(id);
    };
    apply();
    const onHashChange = () => {
      appliedHash.current = null;
      apply();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [products]);
  useEffect(() => {
    if (!target) return;
    const raf = requestAnimationFrame(() => {
      const element = document.getElementById(target);
      element?.scrollIntoView({ block: 'center', behavior: 'auto' });
      element?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [target, activeCategory]);
  const normalized = query.trim().toLowerCase();
  const visibleSections = menuSections
    .filter((section) => activeCategory === 'all' || section.id === activeCategory)
    .map((section) => ({
      section,
      items: products
        .filter(
          (product) =>
            product.section_id === section.id &&
            product.is_published_active !== false &&
            (!familyFilter || product.family === familyFilter) &&
            (!normalized ||
              `${product.name} ${product.description ?? ''}`.toLowerCase().includes(normalized)),
        )
        .sort((a, b) => a.sort_order - b.sort_order),
    }))
    .filter(({ items }) => items.length > 0);
  const available = checkoutPolicy?.available === true;
  const hasDelivery = available && checkoutPolicy.orderTypes.includes('Delivery');
  return (
    <main className="shell menu-shell" data-page="menu">
      <div className="menu-heading">
        <h1>Our menu</h1>
      </div>
      <div className="pickup">
        <div className="pickup-left">
          <div className="pickup-status">
            <strong>
              <span
                className={`dot${!checkoutPolicy || loading ? ' unknown' : available ? '' : ' closed'}`}
              />
              {orderingStatus(checkoutPolicy, shop, loading, error)}
            </strong>
            <p>
              <OpeningHoursSummary shop={shop} loading={loading} />
            </p>
          </div>
          <div className="separator" />
          <span className="tiny delivery">
            {loading || error === CHECKING_MENU_AVAILABILITY
              ? 'Checking delivery availability…'
              : !checkoutPolicy
                ? 'Delivery availability not confirmed'
                : hasDelivery
                  ? 'Delivery available with an account'
                  : 'Delivery currently unavailable'}
          </span>
        </div>
        <RestaurantInfo />
      </div>
      <div className="workspace">
        <section>
          <div className="menu-tools">
            <div className="menubar">
              <label className="search">
                <Search size={19} />
                <span className="sr-only">Search menu</span>
                <input
                  type="search"
                  placeholder="Search menu"
                  value={query}
                  onChange={(event) => {
                    appliedHash.current = window.location.hash;
                    setQuery(event.target.value);
                    setTarget('');
                  }}
                />
              </label>
            </div>
            <div className="categories" aria-label="Categories">
              <button
                type="button"
                className={activeCategory === 'all' ? 'active' : ''}
                aria-pressed={activeCategory === 'all'}
                onClick={() => selectCategory('all')}
              >
                All
              </button>
              {menuSections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={activeCategory === section.id ? 'active' : ''}
                  aria-pressed={activeCategory === section.id}
                  onClick={() => selectCategory(section.id)}
                >
                  {section.name}
                </button>
              ))}
            </div>
          </div>
          {loading && (
            <div className="grid skeleton-rail" aria-busy="true" aria-label="Loading menu">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} />
              ))}
            </div>
          )}
          {!loading &&
            visibleSections.map(({ section, items }) => {
              const availableItems = items.filter(
                (product) => product.is_active && product.price_minor > 0,
              );
              const unavailable = items.filter(
                (product) => !product.is_active || product.price_minor <= 0,
              );
              const card = (product: (typeof items)[number]) => (
                <ProductOrderCard
                  key={product.id}
                  product={product}
                  extras={extrasByProduct[product.id]}
                  elementId={getOrderProductElementId(product.id)}
                  isTargeted={target === getOrderProductElementId(product.id)}
                />
              );
              return (
                <section className="menu-section" key={section.id}>
                  <div className="section-title">
                    <h2>{section.name}</h2>
                    <span className="tiny">{availableItems.length} available</span>
                  </div>
                  {availableItems.length ? (
                    <div className="grid">{availableItems.map(card)}</div>
                  ) : (
                    <div className="empty-section">Currently unavailable</div>
                  )}
                  {unavailable.length > 0 && (
                    <details
                      className="unavailable-list"
                      open={
                        unavailable.some(
                          (product) => target === getOrderProductElementId(product.id),
                        ) || undefined
                      }
                    >
                      <summary>
                        {unavailable.length} unavailable{' '}
                        {unavailable.length === 1 ? 'item' : 'items'}
                      </summary>
                      <div className="grid">{unavailable.map(card)}</div>
                    </details>
                  )}
                </section>
              );
            })}
          {!loading && !visibleSections.length && (
            <div className="empty-section">
              {error
                ? 'Menu items could not be loaded.'
                : query
                  ? 'No results. Try another search.'
                  : 'No menu items available yet.'}
            </div>
          )}
        </section>
        <DesktopBag />
      </div>
    </main>
  );
}
