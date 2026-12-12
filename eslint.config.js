import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['mods/**/.claude-plugin/types/**', '**/dist/**', '**/node_modules/**', 'test-results/**', '.worktrees/**', 'mods/**/dist/**', 'extensions/*/out/**', 'extensions/*/build/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The accessibility checker is for tests only: nothing the interface ships imports axe-core.
    files: ['web/src/**/*.{ts,tsx}'],
    ignores: ['web/src/test/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [{ name: 'axe-core', message: 'axe-core is for the accessibility tests in web/src/test/a11y only.' }] }] },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-control-regex': 'off',
    },
  },
);
