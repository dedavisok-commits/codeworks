import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { sleeperFor } from './sleeper.js';
import { settings, type SleepSettings } from './settings.js';
import { setWaker } from './upnext.js';

/**
 * Sleep and wake for idle sessions. An ordinary session that has sat idle can give its memory back and come
 * back when it is answered: it closes the way the End button does (Sessions.sleepSession), keeps its conversation on disk,
 * and wakes with the same conversation and settings (Sessions.wakeSession). The checks that keep a session awake are
 * Helper sessions' (services/idleHolds.ts) plus a pin. Turning the feature on adds the buttons only; the timer is the owner's
 * separate yes (settings.auto). Folder: sleeper.ts (checks, sleep, wake, timer), routes.ts, settings.ts, upnext.ts (Up next
 * sees a sleeping session as not ended), words.ts. Web side: web/src/features/sleep/.
 */
export const feature: ServerFeature<SleepSettings> = {
  id: 'sleep',
  title: 'Sleep and wake',
  description: 'Lets an idle session give its memory back (Sleep now, or by a timer you set) and wakes it, with the same conversation, when you answer it.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: false, clean: false },
  idea: 82,
  settings,
  routes,
  service(ctx, f) {
    const sleeper = sleeperFor(ctx, f);
    setWaker({ wake: sleeper.wakeSoon, pending: sleeper.setPending });
    sleeper.start();
    return () => { sleeper.stop(); setWaker(null); };
  },
  stores: [{
    name: 'Sleep pins and sleeping sessions',
    where: 'kv',
    perProject: false,
    whyNotPerProject: 'A pin and a sleeping session belong to a session, and hold only its id, times and launch settings (kept in CodeWorks, not in a project folder).',
    prune: (ctx, _now) => {
      const pins = ctx.kv.get<Record<string, true>>('sleep:pins', {});
      let n = 0;
      for (const id of Object.keys(pins)) if (!ctx.sessions.get(id)) { delete pins[id]; n++; }
      if (n) ctx.kv.set('sleep:pins', pins);
      return n;
    },
  }],
};
