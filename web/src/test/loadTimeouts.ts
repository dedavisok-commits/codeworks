import { configure } from '@testing-library/react';

/**
 * Timeouts for a busy box. Landings run the full check while several coders run their own
 * suites, at load 15 to 35 on 12 cores; render tests then missed testing-library's 1 s wait for an element and vitest's
 * 5 s per test, and failed on one run and passed on the next. A test that is really broken still fails, only later.
 */
configure({ asyncUtilTimeout: 5_000 });
