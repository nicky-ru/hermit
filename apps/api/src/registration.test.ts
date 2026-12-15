import { expect, it } from 'vitest';
import { discoveryDocuments } from './discovery-documents.js';
import {
  matchesRegistrationUri,
  registrationDocument,
} from './registration.js';

it('matches hosted and inline registrations for the configured service', () => {
  const origin = 'https://research.example';
  const metadata = 'https://identity.example';
  const inline = (endpoint: string) =>
    'data:application/json;base64,' +
    Buffer.from(
      JSON.stringify({
        type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
        services: [{ name: 'web', endpoint }],
      }),
    ).toString('base64');

  expect(
    matchesRegistrationUri(
      `${metadata}/.well-known/agent-registration.json`,
      origin,
      metadata,
    ),
  ).toBe(true);
  expect(
    matchesRegistrationUri(inline(`${origin}/api/proof`), origin, metadata),
  ).toBe(true);
  expect(
    matchesRegistrationUri(
      inline('https://other.example/api/proof'),
      origin,
      metadata,
    ),
  ).toBe(false);
  expect(
    matchesRegistrationUri(
      'data:application/json;base64,invalid',
      origin,
      metadata,
    ),
  ).toBe(false);
});

it('advertises callable paid resources, public proof and feedback metadata', () => {
  const origin = 'https://research.example';
  const profile = registrationDocument(
    origin,
    'https://identity.example',
    '42',
  );
  const paid = profile.services.filter((service) => service.x402Support);
  expect(paid.map(({ endpoint }) => endpoint)).toEqual([
    `${origin}/x402/brief`,
    `${origin}/x402/signal/NVDAc`,
    `${origin}/x402/signal/AAPLc`,
    `${origin}/x402/signal/METAc`,
    `${origin}/x402/signal/GOOGLc`,
    `${origin}/x402/trade-draft`,
  ]);
  for (const service of profile.services) {
    expect(service.description).toBeTruthy();
    expect(service.capabilities.length).toBeGreaterThan(0);
  }
  expect(profile.services).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        endpoint: `${origin}/SKILL.md`,
        method: 'GET',
        x402Support: false,
      }),
      expect.objectContaining({
        endpoint: `${origin}/discovery/resources`,
        method: 'GET',
        x402Support: false,
      }),
      expect.objectContaining({
        endpoint: `${origin}/api/proof`,
        method: 'GET',
        x402Support: false,
      }),
      expect.objectContaining({
        endpoint: `${origin}/x402/trade-draft`,
        method: 'POST',
        x402Support: true,
      }),
      expect.objectContaining({
        endpoint: `${origin}/api/feedback/payload`,
        method: 'POST',
        x402Support: false,
      }),
    ]),
  );
  expect(profile.image).toBe('https://identity.example/.well-known/hermit.svg');
  expect(profile.registrations[0]?.agentId).toBe(42);
});

it('uses the active basket when supplied by the API', () => {
  const origin = 'https://research.example';
  const profile = registrationDocument(origin, origin, undefined, ['TEST']);
  expect(
    profile.services
      .filter(({ x402Support }) => x402Support)
      .map(({ endpoint }) => endpoint),
  ).toEqual([
    `${origin}/x402/brief`,
    `${origin}/x402/signal/TEST`,
    `${origin}/x402/trade-draft`,
  ]);
});

it('cross-links x402 discovery, OpenAPI and llms.txt using the deploy origin', () => {
  const origin = 'https://research.example';
  const documents = discoveryDocuments(origin, ['TEST']);
  const [manifest, spec, guide] = documents;
  expect(manifest?.path).toBe('/.well-known/x402');
  expect(JSON.parse(manifest?.body ?? '')).toMatchObject({
    x402Version: 2,
    agentRegistration: `${origin}/.well-known/agent-registration.json`,
    discovery: `${origin}/discovery/resources`,
    openapi: `${origin}/openapi.json`,
    llms: `${origin}/llms.txt`,
    resources: [
      { url: `${origin}/x402/brief`, method: 'GET' },
      { url: `${origin}/x402/signal/TEST`, method: 'GET' },
      { url: `${origin}/x402/trade-draft`, method: 'POST' },
    ],
  });
  expect(JSON.parse(spec?.body ?? '')).toMatchObject({
    openapi: '3.1.0',
    paths: {
      '/discovery/resources': { get: {} },
      '/x402/brief': {
        get: { responses: { 402: { headers: { 'PAYMENT-REQUIRED': {} } } } },
      },
      '/x402/signal/{ticker}': { parameters: [{ schema: { enum: ['TEST'] } }] },
      '/x402/trade-draft': { post: {} },
    },
  });
  expect(guide?.body).toContain(`${origin}/discovery/resources`);
  expect(guide?.body).toContain(
    `${origin}/.well-known/agent-registration.json`,
  );
});

it('omits /x402/trade-draft consistently when includeTradeDraft is false', () => {
  const origin = 'https://research.example';
  const profile = registrationDocument(origin, origin, undefined, ['TEST'], {
    includeTradeDraft: false,
  });
  expect(
    profile.services
      .filter(({ x402Support }) => x402Support)
      .map(({ endpoint }) => endpoint),
  ).toEqual([`${origin}/x402/brief`, `${origin}/x402/signal/TEST`]);

  const [manifest, spec] = discoveryDocuments(origin, ['TEST'], {
    includeTradeDraft: false,
  });
  expect(
    (
      JSON.parse(manifest?.body ?? '') as { resources: { url: string }[] }
    ).resources.map(({ url }) => url),
  ).toEqual([`${origin}/x402/brief`, `${origin}/x402/signal/TEST`]);
  expect(
    (JSON.parse(spec?.body ?? '') as { paths: Record<string, unknown> }).paths,
  ).not.toHaveProperty('/x402/trade-draft');
});
