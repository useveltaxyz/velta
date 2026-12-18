// Shell for /status, /support, /terms, /privacy, /security and /vault: the
// shared site header plus the page column. The footer comes from the root
// layout, so every page lists the same Status, Support, Security, Terms,
// Privacy, Twitter and GitHub links.
import { SiteNav } from '../site-nav.jsx';

export function Shell({ current, children }) {
  return (
    <>
      <SiteNav current={current} />
      <main className="wrap sh">{children}</main>
    </>
  );
}
