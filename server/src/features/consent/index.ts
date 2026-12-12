import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { DATA_DIR } from '../../config.js';
import { setConsentGate } from '../../lib/setup.js';
import { CONSENT_ROUTES, RECORD_ROUTES, consentRoutes } from './routes.js';
import { agreedTo, readWording } from './store.js';

/**
 * Consent step on the Welcome page (Education group). When the server has a notice from the school
 * (consent.json in CodeWorks' data folder: what the teacher can see, the AI rules, how long things are kept), the Welcome
 * page shows it after the owner's password and before Sign in to Claude; ticking that it was read and pressing I agree saves
 * an entry in consent-record.json, which the owner can download and send on. No notice: no step. It adds no way to sign in
 * or to set a password: it sits behind the setup login, and setup's own steps are unchanged (lib/setup.ts setConsentGate).
 */
export const feature: ServerFeature = {
  id: 'consent',
  title: 'Consent step',
  description: "Shows your school's notice on a new server's Welcome page and keeps a record when it is agreed to.",
  group: 'edu',
  edition: 'both',
  defaultOn: { ...EDU_DEFAULT },
  idea: 98,
  routes: (app, ctx) => consentRoutes(app, ctx),
  service: () => {
    const wording = () => readWording(DATA_DIR);
    setConsentGate({
      // A consent.json that is there but can't be used still holds setup at the step (it says why): a school that set up a
      // notice never gets a server that quietly skips it.
      wanted: () => wording() !== null,
      pending: () => { const w = wording(); return w !== null && (!('wording' in w) || !agreedTo(DATA_DIR, w.wording.sha256)); },
      routes: CONSENT_ROUTES,
      recordRoutes: RECORD_ROUTES,
    });
    return () => setConsentGate(null);
  },
  stores: [{
    name: 'Consent record',
    where: 'files',
    perProject: false,
    whyNotPerProject: "The notice and the agreement belong to this server's owner, not to one project.",
  }],
};
