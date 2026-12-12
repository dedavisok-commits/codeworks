import { PREF_CALM, PREF_KEYS_OFF, PREF_RM_TABS, setPref, usePref } from '../../lib/a11yPrefs';

/**
 * Settings › Accessibility: two choices kept on this device only. Calm tabs replace the flashing worksheet-tab colours
 * with steady, high-contrast ones; one-key shortcuts can be turned off. Help: accessibility.
 */
export default function Accessibility() {
  const calm = usePref(PREF_CALM);
  const keysOff = usePref(PREF_KEYS_OFF);
  const rm = usePref(PREF_RM_TABS);
  return (
    <section className="card set-card" data-card="accessibility" aria-label="Accessibility">
      <h3>Accessibility</h3>
      <p className="sub">These choices belong to this device only. See the Accessibility topic in Help for what works and what does not yet.</p>
      <div className="set-row">
        <label className="lbl" htmlFor="set-calm">Calm, high-contrast tabs</label>
        <input id="set-calm" type="checkbox" checked={calm} onChange={(e) => setPref(PREF_CALM, e.target.checked)} />
        <span className="muted">Worksheet tabs stay steady and readable; a tab that needs you gets a bright bar along its bottom instead of flashing.</span>
      </div>
      <div className="set-row">
        <label className="lbl" htmlFor="set-rm">Follow my computer's reduce-motion for tabs</label>
        <input id="set-rm" type="checkbox" checked={rm} onChange={(e) => setPref(PREF_RM_TABS, e.target.checked)} />
        <span className="muted">When your computer asks for reduced motion, the tabs stop blinking and keep their colours, and a tab that needs you gets a bar along its bottom. Off, the tabs blink as they always have.</span>
      </div>
      <div className="set-row">
        <label className="lbl" htmlFor="set-keys">Turn off one-key shortcuts</label>
        <input id="set-keys" type="checkbox" checked={keysOff} onChange={(e) => setPref(PREF_KEYS_OFF, e.target.checked)} />
        <span className="muted">The keys ?, N, T and G then a letter do nothing. Shortcuts with Ctrl, such as Ctrl+K, still work.</span>
      </div>
    </section>
  );
}
