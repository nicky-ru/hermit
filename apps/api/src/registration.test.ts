import { expect, it } from 'vitest';
import { registrationDocument } from './registration.js';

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
  ]);
  for (const service of profile.services) {
    expect(service.description).toBeTruthy();
    expect(service.capabilities.length).toBeGreaterThan(0);
  }
  expect(profile.services).toEqual(
    expect.arrayContaining([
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
  ).toEqual([`${origin}/x402/brief`, `${origin}/x402/signal/TEST`]);
});
