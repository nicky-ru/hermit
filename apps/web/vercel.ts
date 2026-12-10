const rawOrigin = process.env.HERMIT_API_ORIGIN;
if (!rawOrigin)
  throw new Error('HERMIT_API_ORIGIN is required for a Vercel build');
const api = new URL(rawOrigin);
if (
  api.protocol !== 'https:' ||
  api.username ||
  api.password ||
  api.pathname !== '/' ||
  api.search ||
  api.hash
)
  throw new Error('HERMIT_API_ORIGIN must be the persistent HTTPS API origin');

export const config = {
  framework: 'vite',
  installCommand: 'pnpm install --frozen-lockfile',
  buildCommand: 'pnpm build',
  outputDirectory: 'dist',
  rewrites: [
    ...['api', 'x402', 'discovery'].map((prefix) => ({
      source: `/${prefix}/:path*`,
      destination: `${api.origin}/${prefix}/:path*`,
    })),
    { source: '/playground', destination: '/index.html' },
  ],
};
