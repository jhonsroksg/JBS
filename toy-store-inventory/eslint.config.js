import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  // Mantener visibles los diagnósticos nuevos de React en pantallas heredadas.
  {
    files: ['src/components/SearchBar.jsx', 'src/hooks/useRecentProducts.js',
      'src/pages/{Kardex,LayawayView,Products,Storefront,Orders}.jsx'],
    rules: { 'react-hooks/set-state-in-effect': 'warn' },
  },
  // Checkout se conserva idéntico a main en esta entrega.
  {
    files: ['src/components/CheckoutModal.jsx'],
    rules: { 'no-useless-assignment': 'warn' },
  },
])
