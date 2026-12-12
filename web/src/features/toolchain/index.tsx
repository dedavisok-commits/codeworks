import type { WebFeature } from '../types';
import { ToolchainCard } from './ToolchainCard';
import { ToolchainRow } from './ToolchainRow';

/** Toolchain file (mise). Its title, group and switch come from the server definition (server/src/features/toolchain). */
export const feature: WebFeature = {
  id: 'toolchain',
  slots: [
    { slot: 'newProject.row', label: 'Toolchain', order: 20, render: ToolchainRow },
    { slot: 'settings.card', label: 'Check a project\'s toolchain', render: () => <ToolchainCard /> },
  ],
};
