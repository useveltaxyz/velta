// One header for every page outside the static landing (/status, /support,
// /terms, /privacy, /security, /vault, /docs, /plugins, /directory, /tools and /app), so
// the logo, links and order are the same everywhere. The landing page in
// public/landing.html carries the same links in its own markup.
import './site-nav.css';
export const NAV_LINKS = [
  ['/app', 'Account'],
  ['/#home-models', 'Models'],
  ['/docs', 'Docs'],
  ['/tools', 'Tools'],
  ['/plugins', 'Plugins'],
  ['/directory', 'Directory'],
  ['/status', 'Status'],
];

export function Logo() {
  return (<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="vg" x1="0" y1="0" x2="32" y2="32"><stop offset="0" stopColor="#ecd3a8" /><stop offset=".55" stopColor="#d4af7a" /><stop offset="1" stopColor="#a78bfa" /></linearGradient></defs><path d="M6 27V15.5C6 9.6 10.5 5 16 5s10 4.6 10 10.5V27" fill="none" stroke="url(#vg)" strokeWidth="2.4" strokeLinecap="round" /><path d="M11 12.5 16 22l5-9.5" fill="none" stroke="url(#vg)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /><circle cx="16" cy="26.5" r="1.6" fill="#d4af7a" /></svg>);
}

export function SiteNav({ current, action }) {
  return (
    <nav className="top" aria-label="Main">
      <div className="wrap in">
        <a className="logo" href="/" aria-label="Velta home"><Logo />Velta</a>
        <div className="nl">
          {NAV_LINKS.map(([href, label]) => (
            <a key={href} href={href} aria-current={href === current ? 'page' : undefined}>{label}</a>
          ))}
        </div>
        <div className="nav-act">{action ?? <a className="btn p" href="/app">Sign in free</a>}</div>
      </div>
    </nav>
  );
}
