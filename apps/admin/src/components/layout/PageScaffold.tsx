import type { ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link, useLocation } from 'wouter';

export function PageScaffold({
  eyebrow,
  title,
  description,
  primaryAction,
  className,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  primaryAction?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const [location] = useLocation();
  const secondary =
    /^(?:\/purchasing|\/finance|\/whatsapp|\/customers|\/delivery|\/staff|\/reports)(?:\/|$)/.test(
      location,
    );
  return (
    <section
      className={['admin-page', className].filter(Boolean).join(' ')}
      aria-labelledby="admin-page-title"
    >
      <header className="admin-page__header">
        <div>
          {eyebrow ? <p className="admin-page__eyebrow">{eyebrow}</p> : null}
          <div className="admin-page__title-row">
            {secondary ? (
              <Link
                className="admin-page__mobile-back"
                href="/more"
                aria-label="Back to More"
                title="Back to More"
              >
                <ChevronLeft size={22} aria-hidden="true" />
              </Link>
            ) : null}
            <h1 id="admin-page-title">{title}</h1>
          </div>
          {description ? <p className="admin-page__description">{description}</p> : null}
        </div>
        {primaryAction ? <div className="admin-page__primary-action">{primaryAction}</div> : null}
      </header>
      {children ? <div className="admin-page__body">{children}</div> : null}
    </section>
  );
}
