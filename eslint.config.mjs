import js from '@eslint/js';

/**
 * TypeScript sources are type-checked by `tsc --noEmit` (`npm run typecheck`),
 * so ESLint here covers the plain-JavaScript test harness. Keeping the lint
 * scope to JavaScript avoids the dependency conflict between TypeScript 7.x
 * and the TypeScript-aware ESLint parsers.
 */
export default [
  js.configs.recommended,
  {
    files: ['test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        __dirname: 'readonly',
        process: 'readonly',
        require: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        Buffer: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        Response: 'readonly',
        ReadableStream: 'readonly',
        URL: 'readonly',
        AbortController: 'readonly',
        setImmediate: 'readonly',
      },
    },
    rules: {
      // Test harnesses intentionally shadow some globals.
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Regexes in tests deliberately include literal slashes.
      'no-useless-escape': 'off',
    },
  },
  {
    ignores: ['build/**', 'release/**', 'node_modules/**'],
  },
];
