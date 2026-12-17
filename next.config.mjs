/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  async rewrites() { return [{ source: '/', destination: '/landing.html' }]; },
};
