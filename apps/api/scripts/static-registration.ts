import { mkdir, writeFile } from 'node:fs/promises';
import { discoveryDocuments } from '../src/discovery-documents.js';
import { profileImage, registrationDocument } from '../src/registration.js';

const dir = new URL('../../web/dist/.well-known/', import.meta.url);
const publicUrl =
  process.env.PUBLIC_BASE_URL ||
  (process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : 'http://localhost:3001');
const metadataUrl = process.env.ERC8004_METADATA_ORIGIN || publicUrl;
await mkdir(dir, { recursive: true });
await Promise.all([
  writeFile(
    new URL('agent-registration.json', dir),
    JSON.stringify(
      registrationDocument(
        publicUrl,
        metadataUrl,
        process.env.ERC8004_AGENT_ID || undefined,
      ),
    ),
  ),
  writeFile(new URL('hermit.svg', dir), profileImage),
  ...discoveryDocuments(publicUrl).map(({ path, body }) =>
    writeFile(new URL(`..${path}`, dir), body),
  ),
]);
