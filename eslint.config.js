import js from '@eslint/js';
import globals from 'globals';

export default [
  // Data, logs and generated output are not linted (same list SonarQube excludes, plus build output).
  { ignores: ['eval/', 'runs/', 'reports/', 'docs/', 'coverage/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
  },
];
