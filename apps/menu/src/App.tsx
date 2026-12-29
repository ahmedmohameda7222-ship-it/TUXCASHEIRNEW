import { Component, lazy, Suspense, useEffect, type ReactNode } from 'react';
import { preload } from 'react-dom';
import { Switch, Route, Router as WouterRouter, useLocation } from 'wouter';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import { CartProvider, useCart } from '@/context/CartContext';
import { MenuProvider, useMenu } from '@/context/MenuContext';
import { CartDrawer } from '@/components/cart/CartDrawer';
import { StickyCartBar } from '@/components/cart/StickyCartBar';
import Home from '@/pages/Home';
import OrderNow from '@/pages/OrderNow';
import { CustomerAccountProvider } from '@/account/CustomerAccount';
import { EmailActionPanel } from '@/account/EmailActionPanel';
import { resolveCanonicalCategoryRoute } from '@/lib/product-routes';
import { homeHeroAsset } from '@/lib/approved-photos';

// Keep the receipt, account, map and legal page UI off the critical home path.
// EmailActionPanel deliberately remains a static import: its module captures and
// removes verification/recovery tokens before any account providers mount.
const TrackOrder = lazy(() => import('@/pages/TrackOrder'));
const PrivacyNotice = lazy(() => import('@/pages/PrivacyNotice'));
const TermsNotice = lazy(() => import('@/pages/TermsNotice'));
const CustomerAccountPanel = lazy(async () => ({
  default: (await import('@/account/CustomerAccountPanel')).CustomerAccountPanel,
}));
const OrderHistoryPage = lazy(async () => ({
  default: (await import('@/account/OrderHistoryPage')).OrderHistoryPage,
}));

// A lost connection while loading a new route must not unmount the menu shell,
// erase the bag, or show an entirely blank screen. The user can retry the failed
// chunk via a controlled reload; normal route navigation resets the boundary.
class RouteLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="shell menu-heading">
        <p role="alert">This page could not load. Check your connection and try again.</p>
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </main>
    );
  }
}
function LoadingRoute() {
  return (
    <main className="shell menu-heading" aria-busy="true">
      <p role="status">Loading…</p>
    </main>
  );
}

const queryClient = new QueryClient();
function CanonicalCategoryRoute({ slug }: { slug: string }) {
  const target = resolveCanonicalCategoryRoute(slug);
  return <OrderNow key={slug} initialCategorySlug={target.categorySlug} family={target.family} />;
}
function CatalogAvailabilityBanner() {
  const { error } = useMenu();
  if (!error) return null;
  return (
    <div role="alert" className="catalog-banner">
      {error}
    </div>
  );
}
function Router() {
  const [location] = useLocation();
  const { totalItems } = useCart();
  // Prioritize the actual LCP photo only on Home; never force the image on
  // direct Tracking, account, verification or Menu deep links.
  if (location === '/') {
    const hero = homeHeroAsset();
    preload(hero.preload, { as: 'image', type: hero.type, fetchPriority: 'high' });
  }
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [location]);
  return (
    <div className="site-layout" data-has-bag={totalItems > 0}>
      <Navbar />
      {location !== '/privacy' && location !== '/terms' && <CatalogAvailabilityBanner />}
      <div className="site-main">
        <RouteLoadBoundary key={location}>
          <Suspense fallback={<LoadingRoute />}>
            <Switch>
              <Route path="/" component={Home} />
              <Route path="/menu">{() => <OrderNow />}</Route>
              <Route path="/order-now">{() => <OrderNow />}</Route>
              <Route path="/track-order" component={TrackOrder} />
              <Route path="/privacy" component={PrivacyNotice} />
              <Route path="/terms" component={TermsNotice} />
              <Route path="/account" component={CustomerAccountPanel} />
              <Route path="/account/orders" component={OrderHistoryPage} />
              <Route path="/account/confirm" component={CustomerAccountPanel} />
              <Route path="/account/reset" component={CustomerAccountPanel} />
              <Route path="/account/google" component={CustomerAccountPanel} />
              <Route path="/account/email-action" component={EmailActionPanel} />
              <Route path="/tux-burger">{() => <CanonicalCategoryRoute slug="tux-burger" />}</Route>
              <Route path="/tuxify">{() => <CanonicalCategoryRoute slug="tuxify" />}</Route>
              <Route path="/hawawshi">{() => <CanonicalCategoryRoute slug="hawawshi" />}</Route>
              <Route path="/fries">{() => <CanonicalCategoryRoute slug="fries" />}</Route>
              <Route path="/combos">{() => <CanonicalCategoryRoute slug="combo" />}</Route>
              <Route path="/drinks">{() => <CanonicalCategoryRoute slug="drinks" />}</Route>
              <Route path="/products/:slug">
                {(params) => <CanonicalCategoryRoute slug={params.slug} />}
              </Route>
              <Route component={NotFound} />
            </Switch>
          </Suspense>
        </RouteLoadBoundary>
      </div>
      <Footer />
      <CartDrawer />
      <StickyCartBar />
    </div>
  );
}
export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MenuProvider>
          <CustomerAccountProvider>
            <CartProvider>
              <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
                <Router />
              </WouterRouter>
              <Toaster />
            </CartProvider>
          </CustomerAccountProvider>
        </MenuProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
