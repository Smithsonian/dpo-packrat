const js = require('@eslint/js');
const tseslint = require('typescript-eslint');
const reactPlugin = require('eslint-plugin-react');
const reactHooks = require('eslint-plugin-react-hooks');
const importPlugin = require('eslint-plugin-import');
const globals = require('globals');

module.exports = tseslint.config(
    {
        ignores: [
            '**/node_modules/',
            '**/dist/',
            '**/coverage/',
            '**/build/',
            '**/.webpack/',
            'client/src/types/graphql.tsx',
            'client/public/',
            'server/types/graphql.ts',
            'server/var/',
            'docs/',
        ],
    },
    js.configs.recommended,
    {
        // TypeScript recommended rules apply to TS files only (keeps require() etc. in .js config files clean).
        files: ['**/*.{ts,tsx}'],
        extends: [...tseslint.configs.recommended],
    },
    {
        files: ['**/*.{js,jsx,ts,tsx}'],
        languageOptions: {
            ecmaVersion: 2020,
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
            globals: { ...globals.browser, ...globals.node },
        },
        plugins: { react: reactPlugin, 'react-hooks': reactHooks, import: importPlugin },
        settings: { react: { version: '18.2' } },
        rules: {
            ...reactPlugin.configs.recommended.rules,
            // The client compiles with the automatic JSX runtime (tsconfig "jsx": "react-jsx"),
            // so React does not need to be in scope for JSX.
            ...reactPlugin.configs['jsx-runtime'].rules,
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'warn',
            // Code-quality rules only. Prettier owns ALL formatting (indent / semi / quotes /
            // spacing / jsx layout) via .prettierrc.js, so eslint's deprecated stylistic rules and
            // the removed @typescript-eslint/{semi,indent,brace-style,type-annotation-spacing} are
            // intentionally not reintroduced here.
            camelcase: 'error',
            'prefer-const': 'error',
            'no-var': 'error',
            'object-shorthand': ['error', 'always'],
            'import/newline-after-import': ['error', { count: 1 }],
            'no-unused-vars': 'off',
            'require-atomic-updates': 'off',
            'react/jsx-boolean-value': 'error',
            'react/jsx-no-bind': ['error', { allowArrowFunctions: true }],
            'react/jsx-no-literals': 'off',
        },
    },
    {
        files: ['**/*.{ts,tsx}'],
        rules: {
            '@typescript-eslint/no-inferrable-types': 'off',
            '@typescript-eslint/no-empty-function': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
            // Client code still uses require(), expression statements and empty object types; the
            // server and common packages enforce these rules (next block).
            '@typescript-eslint/no-require-imports': 'off',
            '@typescript-eslint/no-unused-expressions': 'off',
            '@typescript-eslint/no-empty-object-type': 'off',
        },
    },
    {
        files: ['server/**/*.ts', 'common/**/*.ts'],
        rules: {
            '@typescript-eslint/no-require-imports': 'error',
            '@typescript-eslint/no-unused-expressions': 'error',
            '@typescript-eslint/no-empty-object-type': 'error',
        },
    },
    {
        // Test code legitimately leans on non-null assertions and `any` (mock/prototype plumbing).
        files: ['server/tests/**/*.ts'],
        rules: {
            '@typescript-eslint/no-non-null-assertion': 'off',
            '@typescript-eslint/no-explicit-any': 'off',
        },
    },
    {
        // All audit writes must go through AuditFactory.emit(); direct prisma.audit.create bypasses
        // actor resolution, tier policy, and idSystemObject population.
        files: ['server/**/*.ts'],
        ignores: ['server/audit/**', 'server/db/api/Audit.ts', 'server/tests/**'],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector: "MemberExpression[object.property.name='audit'][property.name=/^create(Many)?$/]",
                    message: 'Direct prisma.audit.create is banned outside server/audit/**. Use AuditFactory.emit() instead.',
                },
            ],
        },
    },
);
