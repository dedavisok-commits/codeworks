import path from 'node:path';

/**
 * Plugin folders that CodeWorks adds to a session's launch through a feature's launch part (not the bridge mod, not the Mods
 * window's mods). Claude Code's own inventory is taken without them, so the slash list (services/commands.ts) and the Control
 * page's Skills card (services/control/claudeConfig.ts) ask here to show their skills. A feature registers its folder in its
 * `service` while it is on and takes it back when turned off, so what these lists show follows the switch at once.
 */
export interface ExtraPlugin {
  /** The plugin's name in its .claude-plugin/plugin.json: skills are typed /<name>:<skill>. */
  name: string;
  /** Absolute folder of the plugin. */
  dir: string;
  /** Where the Skills card says it comes from. */
  label: string;
  /** Asked before the lists show its skills: false (the folder fails the feature's own check) hides them. */
  usable?: () => boolean;
}

const registered = new Map<string, ExtraPlugin>();

/** Registers a plugin folder under the feature's id; the function returned takes it back. */
export function addExtraPlugin(featureId: string, plugin: ExtraPlugin): () => void {
  if (!path.isAbsolute(plugin.dir)) throw new Error('A plugin folder is absolute');
  registered.set(featureId, plugin);
  return () => { if (registered.get(featureId) === plugin) registered.delete(featureId); };
}

/** The registered plugin folders, A to Z by feature id; the ones whose own check fails are left out. */
export function extraPlugins(): ExtraPlugin[] {
  return [...registered.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, p]) => p).filter((p) => {
    try { return p.usable ? p.usable() : true; } catch { return false; }
  });
}
