/* ESLint (flat config) per il server V6 Sign / V6 Attend e i loro test:
 * CommonJS Node, niente React. Base: js.recommended + variabili Node.
 * Sta alla radice per coprire anche tests/ (i file fuori dalla cartella della
 * config verrebbero ignorati); @eslint/js vive in server/node_modules e si
 * risolve da lì. */
import { createRequire } from 'module';
const serverRequire = createRequire(new URL('./server/package.json', import.meta.url));
const js = serverRequire('@eslint/js');

export default [
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setImmediate: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        AbortController: 'readonly',
        fetch: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        require: 'readonly',
        module: 'writable',
        exports: 'writable',
        global: 'writable'
      }
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }]
    }
  },
  {
    files: ['tests/run-tests.js'],
    rules: {
      'no-undef': 'off'
    }
  },
  {
    files: ['js/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        document: 'readonly',
        window: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        history: 'readonly',
        alert: 'readonly',
        confirm: 'readonly',
        open: 'readonly',
        getComputedStyle: 'readonly',
        indexedDB: 'readonly',
        crypto: 'readonly',
        performance: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        Image: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        DOMParser: 'readonly',
        requestAnimationFrame: 'readonly',
        createImageBitmap: 'readonly',
        SignaturePad: 'readonly'
      }
    }
  },
  {
    files: ['sw.js'],
    languageOptions: {
      globals: {
        self: 'readonly',
        caches: 'readonly',
        clients: 'readonly',
        skipWaiting: 'readonly',
        location: 'readonly'
      }
    }
  },
  {
    ignores: ['**/node_modules/**', 'server/assets/**', 'qrcode-generator.js']
  }
];
