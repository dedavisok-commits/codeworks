import { setEditionForTests } from '../src/profile/index.js';

// Each test file runs as the home edition unless it says otherwise (setEditionForTests('clean')), as the tests are written.
// In the repo that is the edition anyway. In the clean source, whose home profile is the clean one,
// the home code paths then run with the clean profile's neutral values, and every test of the clean edition still switches
// to it itself. CODEWORKS_EDITION=clean runs every test as the clean edition.
if (process.env.CODEWORKS_EDITION !== 'clean') setEditionForTests('home');
