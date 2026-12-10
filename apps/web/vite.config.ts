import { defineConfig } from 'vite';

const api = process.env.HERMIT_API_ORIGIN ?? 'http://127.0.0.1:3001';

export default defineConfig({
  server: {
    proxy: {
      '/api': api,
      '/x402': api,
      '/discovery': api,
      '/.well-known': api,
    },
  },
});
