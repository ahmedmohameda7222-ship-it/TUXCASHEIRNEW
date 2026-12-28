import { Link } from 'wouter';
import type { ComponentProps } from 'react';

// Native SPA navigation: no logo overlay, forced delay, or interception of modifier clicks.
export function NavLink(props: ComponentProps<typeof Link>) {
  return <Link {...props} />;
}
