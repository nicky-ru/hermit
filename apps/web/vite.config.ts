import { defineConfig } from 'vite';
import { discoveryDocuments } from '../api/src/discovery-documents.js';
import { profileImage, registrationDocument } from '../api/src/registration.js';

// The standalone Vite dev server proxies API requests to the local Express process.
const localApi = process.env.HERMIT_API_ORIGIN ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [
    {
      name: 'hermit-registration-metadata',
      configureServer(server) {
        const publicUrl = process.env.PUBLIC_BASE_URL || localApi;
        const metadataUrl = process.env.ERC8004_METADATA_ORIGIN || publicUrl;
        for (const document of discoveryDocuments(publicUrl)) {
          server.middlewares.use(document.path, (req, res, next) => {
            if (req.url !== '/' && !req.url?.startsWith('/?')) return next();
            res.setHeader('Content-Type', `${document.type}; charset=utf-8`);
            res.end(document.body);
          });
        }
        server.middlewares.use(
          '/.well-known/agent-registration.json',
          (_req, res) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify(
                registrationDocument(
                  publicUrl,
                  metadataUrl,
                  process.env.ERC8004_AGENT_ID || undefined,
                ),
              ),
            );
          },
        );
        server.middlewares.use('/.well-known/hermit.svg', (_req, res) => {
          res.setHeader('Content-Type', 'image/svg+xml');
          res.end(profileImage);
        });
      },
    },
  ],
  server: {
    proxy: {
      '/api': localApi,
      '/x402': localApi,
      '/discovery': localApi,
    },
  },
});
