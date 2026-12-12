import shots from 'virtual:help-shots';
import { topics, glossary } from 'virtual:help-texts';
import { buildContent, type HelpContent } from './format';

/**
 * Help's text, bundled into the build (it loads with the Help page): every topic file in ./topics, the glossary when it
 * exists, and the screenshots they show (virtual:help-shots, made by ./shotsPlugin.ts from docs/screenshots/). The plugin
 * hands over the text of the edition being built (virtual:help-texts; ./edition.ts): the clean build holds none of the
 * parts only the home edition has.
 */
export const content: HelpContent = buildContent(topics, glossary, shots);
