import './globals.css';
const TITLE = 'Velta — The money layer for AI agents.';
const DESCRIPTION = 'One account, one balance and one Velta key for AI agents, with agent limits. Free to use: Velta pays for every call. No top-ups, no payments, no fees.';
export const metadata = {
  metadataBase: new URL('https://www.usevelta.xyz'),
  title: TITLE,
  description: DESCRIPTION,
  icons: { icon: '/favicon.svg' },
  openGraph: {
    type: 'website',
    url: 'https://www.usevelta.xyz/',
    siteName: 'Velta',
    title: TITLE,
    description: DESCRIPTION,
    images: [{ url: '/og.png', width: 1200, height: 630, alt: TITLE }],
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
    images: ['/og.png'],
  },
};
export const viewport = { width: 'device-width', initialScale: 1 };
export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Sora:wght@500;600;700&family=Inter:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
      </head>
      <body>{children}<footer id="site-footer" className="site-foot"><div className="wrap site-foot-in"><span>© 2026 Velta</span><nav className="site-foot-links" aria-label="Footer"><a href="/status">Status</a><a href="/support">Support</a><a href="/roadmap">Roadmap</a><a href="/changelog">Changelog</a><a href="/security">Security</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="https://x.com/usevelta" target="_blank" rel="noopener noreferrer">Twitter</a><a href="https://github.com/useveltaxyz/velta" target="_blank" rel="noopener noreferrer">Github</a></nav><p className="site-foot-note">Velta is not affiliated with Robinhood, OpenRouter or any model provider. Nothing here is investment advice.</p></div></footer></body>
    </html>
  );
}
