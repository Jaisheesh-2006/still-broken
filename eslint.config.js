import js from '@eslint/js';
import globals from 'globals';

export default [
  // Data, logs and generated output are not linted (same list SonarQube excludes, plus build output).
  { ignores: ['eval/', 'runs/', 'reports/', 'docs/', 'coverage/', '.cache/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    // Saved reproducing tests (proofs/) are CommonJS, as dayjs's own tests are.
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
];
