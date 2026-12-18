/** @type {import('next').NextConfig} */
// One public address: pages on the Vercel default hosts send visitors to
// www.usevelta.xyz. API paths are left alone so existing clients keep working.
const OLD_HOSTS = ['velta-app-six.vercel.app', 'velta-app-1up2.vercel.app'];
export default {
  poweredByHeader: false,
  async rewrites() { return [{ source: '/', destination: '/landing.html' }]; },
  async redirects() {
    return OLD_HOSTS.flatMap((host) => [
      { source: '/', has: [{ type: 'host', value: host }], destination: 'https://www.usevelta.xyz/', permanent: false },
      { source: '/:path((?!api/).+)', has: [{ type: 'host', value: host }], destination: 'https://www.usevelta.xyz/:path', permanent: false },
    ]);
  },
};
