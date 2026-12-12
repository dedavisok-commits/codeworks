import { HOME_PROFILE } from './home';
import { CLEAN_PROFILE } from './clean';
import type { Edition, WebProfile } from './types';

export type { Edition, WebProfile } from './types';

/** The edition this build is (vite.config.ts defines __CW_EDITION__ from CW_EDITION; 'home' unless the clean build). A
 *  constant, so the bundler keeps only the profile it picks. */
export const EDITION: Edition = __CW_EDITION__ === 'clean' ? 'clean' : 'home';
export const PROFILE: WebProfile = __CW_EDITION__ === 'clean' ? CLEAN_PROFILE : HOME_PROFILE;
export const IS_CLEAN = __CW_EDITION__ === 'clean';
