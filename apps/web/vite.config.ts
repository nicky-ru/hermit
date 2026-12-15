import { defineConfig } from 'vite';
import { agentQuickstart } from '../api/src/agent-quickstart.js';
import { discoveryDocuments } from '../api/src/discovery-documents.js';
import { profileImage, registrationDocument } from '../api/src/registration.js';
import {
  homepageFormat,
  markdownType,
  quickstartPath,
  skillPath,
} from './homepage-format.js';

// The standalone Vite dev server proxies API requests to the local Express process.
const localApi = process.env.HERMIT_API_ORIGIN ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [
    {
      name: 'hermit-homepage-negotiation',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = req.url?.split('?')[0];
          if (
            (req.method !== 'GET' && req.method !== 'HEAD') ||
            (path !== '/' && path !== quickstartPath && path !== skillPath)
          )
            return next();

          const format =
            path === '/' ? homepageFormat(req.headers.accept) : 'markdown';
          if (path === '/') {
            res.setHeader('Vary', 'Accept');
            res.setHeader('Cache-Control', 'no-store');
          }
          if (format === 'html') return next();
          if (format === 'markdown') {
            res.setHeader('Content-Type', markdownType);
            return res.end(
              req.method === 'HEAD' ? undefined : agentQuickstart(),
            );
          }
          res.statusCode = 406;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(
            req.method === 'HEAD'
              ? undefined
              : 'Available formats: text/html, text/markdown',
          );
        });
      },
    },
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
