import type { ComponentType, ExoticComponent } from 'react';
import { lazyPage } from '../../lib/lazyPage';
import type { WindowProps } from '../../features/types';
import activityBody from './activity';
import askclaudeBody from './askclaude';
import browserBody from './browser';
import changesBody from './changes';
import codeBody from './code';
import conversationBody from './conversation';
import designBody from './design';
import devconsoleBody from './devconsole';
import errorsBody from './errors';
import filesBody from './files';
import flowchartBody from './flowchart';
import ideasBody from './ideas';
import interviewBody from './interview';
import modsBody from './mods';
import notepadBody from './notepad';
import planBody from './plan';
import previewBody from './preview';
import rulesBody from './rules';
import statusBody from './status';
import styleBody from './style';
import terminalBody from './terminal';
import timelineBody from './timeline';
import todoBody from './todo';
import toolsBody from './tools';
import upnextBody from './upnext';
import waitingonyouBody from './waitingonyou';
import artifactsBody from './artifacts';

/** What draws a window: a component given the window's session, text size and id (WindowProps). */
export type WindowBody = ComponentType<WindowProps> | ExoticComponent<WindowProps>;

/**
 * Every window the program itself has, by kind (win/viewKinds.ts lists the kinds; the help check and a test keep the two
 * in step). A window a feature adds is not here: it comes with the feature (features/Slot.tsx featureViewFor).
 */
export const CORE_BODIES: Readonly<Record<string, WindowBody>> = {
  activity: activityBody,
  askclaude: askclaudeBody,
  browser: browserBody,
  changes: changesBody,
  code: codeBody,
  conversation: conversationBody,
  design: designBody,
  devconsole: devconsoleBody,
  errors: errorsBody,
  files: filesBody,
  flowchart: flowchartBody,
  ideas: ideasBody,
  interview: interviewBody,
  mods: modsBody,
  notepad: notepadBody,
  plan: planBody,
  preview: previewBody,
  rules: rulesBody,
  status: statusBody,
  style: styleBody,
  terminal: terminalBody,
  timeline: timelineBody,
  todo: todoBody,
  tools: toolsBody,
  upnext: upnextBody,
  waitingonyou: waitingonyouBody,
  artifacts: artifactsBody,
  // The three Android windows: in both editions, shown while Android tools is switched on (viewKinds.ts feature).
  builds: lazyPage(() => import('./builds')),
  logcat: lazyPage(() => import('./logcat')),
  phone: lazyPage(() => import('./phone')),
};

/**
 * The program's own windows only the home edition has (win/editionViews.ts), kept behind the edition constant so the clean
 * build never bundles one. None today: the home-only windows are home-only features (homeFeatures/), and the Android
 * windows are in both editions behind their switch.
 */
export const HOME_BODIES: Readonly<Record<string, WindowBody>> = {};
