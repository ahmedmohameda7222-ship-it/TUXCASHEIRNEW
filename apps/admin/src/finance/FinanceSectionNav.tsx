import { Link } from 'wouter';

export type FinanceSection = 'accounts' | 'expenses' | 'reconciliation' | 'settlements' | 'end-day';

const sections = [
  { id: 'accounts', href: '/finance', label: 'Overview' },
  { id: 'expenses', href: '/finance/expenses', label: 'Expenses' },
  { id: 'reconciliation', href: '/finance/reconciliation', label: 'Daily Close' },
] as const;

export function FinanceSectionNav({ active }: { active: FinanceSection; canReconcile?: boolean }) {
  return (
    <nav className="tux-finance-section-nav" aria-label="Finance sections">
      {sections.map((section) => (
        <Link
          key={section.id}
          href={section.href}
          aria-current={active === section.id ? 'page' : undefined}
        >
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
