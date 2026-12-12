import { setFeatures } from '../features/state';
import type { FeatureInfo } from '../features/types';

/**
 * The switches of the program's own parts that are features (server/src/features/<id>/: Android tools, OpenClaw, Other
 * boxes, and Mobile test flows, part of Android tools), as GET /api/features would list them, for render tests of the
 * windows and dialogs that follow them. `on`: the ones switched on (default: all, as on the home edition's first start).
 */
export function setSwitches(on: readonly string[] = ['android-tools', 'openclaw', 'remote-boxes', 'android-flows']): void {
  const row = (id: string, title: string, group: FeatureInfo['group'], extra: Partial<FeatureInfo> = {}): FeatureInfo =>
    ({ id, title, description: '', group, edition: 'both', on: on.includes(id), switchable: group !== 'none', ...extra });
  setFeatures([
    row('android-flows', 'Mobile test flows', 'none', { needs: 'android-tools' }),
    row('android-tools', 'Android tools', 'add'),
    row('openclaw', 'OpenClaw', 'add'),
    row('remote-boxes', 'Other boxes', 'add'),
  ]);
}
