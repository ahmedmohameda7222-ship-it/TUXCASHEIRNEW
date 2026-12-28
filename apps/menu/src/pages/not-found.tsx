import { NavLink } from '@/components/NavLink';
export default function NotFound() {
  return (
    <main className="shell tracking-page">
      <section className="tracking-card">
        <h1>Page not found</h1>
        <p>Try returning to our menu.</p>
        <NavLink href="/menu" className="primary">
          Explore our menu
        </NavLink>
      </section>
    </main>
  );
}
