import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';

/**
 * Feature switches and settings in tests, called the way the person's browser calls them. PUT /api/features and
 * PUT /api/features/:id/settings are person-only (routes/features.ts, lib/personCheck.ts personRefusal): a plain call
 * with the login and its CSRF token is refused with 403. These helpers send the login, the token and Apache's device
 * stamp, and for the one call count it as having come through Apache (inject() has no real connection to look up), then
 * put back whatever the test file had set. Use them for every switch or settings change a test needs; a test of the
 * refusal itself makes its own call.
 */
export interface Login { cookie: string; csrf: string }

/** The headers the browser of one of the devices sends through Apache (the login, its token, the stamp). */
export const browserHeaders = (t: Login): Record<string, string> => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });

/** For setViaApacheForTests: a request counts as Apache's when it carries browserHeaders' marker. */
export const viaTestHeader = (r: ViaReq): boolean => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache';

/** A PUT to one of the feature routes, as the browser makes it. */
export async function featurePut(app: FastifyInstance, t: Login, url: string, payload: unknown): Promise<LightMyRequestResponse> {
  const was = setViaApacheForTests(viaTestHeader);
  try {
    return await app.inject({ method: 'PUT', url, payload: payload as object, headers: browserHeaders(t) });
  } finally { setViaApacheForTests(was); }
}

/** Turns one feature's own switch on or off (PUT /api/features { id, on }). */
export const setFeature = (app: FastifyInstance, t: Login, id: string, on: boolean) => featurePut(app, t, '/api/features', { id, on });

/** Turns a group's one switch on or off (PUT /api/features { group, on }): only 'edu' has one. */
export const setGroup = (app: FastifyInstance, t: Login, group: string, on: boolean) => featurePut(app, t, '/api/features', { group, on });

/** Saves a feature's settings (PUT /api/features/:id/settings). */
export const putFeatureSettings = (app: FastifyInstance, t: Login, id: string, value: unknown) =>
  featurePut(app, t, `/api/features/${encodeURIComponent(id)}/settings`, value);
