import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOME_ONLY_TOPICS, HOME_TOPIC_ONLY_FILES } from './manifest';
import { parseTopic } from './format';
import { HOME_PROFILE } from '../profile/home';

// manifest.ts's two lists of what the clean source's help check doesn't ask for, held to the real topics. Only in the home
// repo: the clean source has no home-only topics to hold them to (its home profile is the clean one).
const TOPICS = path.resolve(import.meta.dirname, 'topics');
const topics = fs.readdirSync(TOPICS).filter((n) => n.endsWith('.md'))
  .map((n) => ({ id: n.slice(0, -3), topic: parseTopic(fs.readFileSync(path.join(TOPICS, n), 'utf8'), n.slice(0, -3)) }));

describe.skipIf(HOME_PROFILE.edition === 'clean')("the help check's home-only lists", () => {
  it('each id in HOME_ONLY_TOPICS has a topic, and it says edition: home', () => {
    for (const id of HOME_ONLY_TOPICS) expect(topics.find((t) => t.id === id)?.topic.edition, id).toBe('home');
  });
  it('each file in HOME_TOPIC_ONLY_FILES is covered, and only by home-only topics', () => {
    for (const f of HOME_TOPIC_ONLY_FILES) {
      const by = topics.filter((t) => t.topic.covers.includes(f));
      expect(by.length, f).toBeGreaterThan(0);
      expect(by.filter((t) => t.topic.edition !== 'home').map((t) => t.id), f).toEqual([]);
    }
  });
});
