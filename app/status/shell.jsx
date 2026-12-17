// Header and footer for /status, /support, /terms, /privacy and /security.
// Only links that exist: Velta has no support inbox, no social account and
// no public repository to point at yet, so none is listed here. When one
// exists, it gets added with the real address, not a guess.
const NAV = [
  ['/app', 'Account'],
  ['/docs', 'Docs'],
  ['/tools', 'Tools'],
  ['/plugins', 'Plugins'],
  ['/status', 'Status'],
  ['/support', 'Support'],
];

export function Shell({ current, children }) {
  return (
    <>
      <nav className="sh-nav">
        <div className="wrap in">
          <a className="brand" href="/">Velta<i>.</i></a>
          <div className="links">
            {NAV.map(([href, label]) => (
              <a key={href} href={href} aria-current={href === current ? 'page' : undefined}>{label}</a>
            ))}
          </div>
        </div>
      </nav>
      <main className="wrap sh">{children}</main>
    </>
  );
}
