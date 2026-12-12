import type { WebFeature } from '../types';
import BoxDoctorCard from './BoxDoctorCard';

/**
 * Box Doctor, web side: a card in the Activity page's System pane (slot system.card) that checks the server when asked
 * and offers the masked report as a download. Title, group and switch are on the server (server/src/features/box-doctor/index.ts).
 * Help: web/src/help/topics/box-doctor.md. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'box-doctor',
  slots: [{ slot: 'system.card', label: 'Box Doctor', order: 40, render: BoxDoctorCard }],
};
