import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// CRA → Vite. @vitejs/plugin-react drives JSX (automatic runtime) + Fast Refresh; the
// react-activation/babel plugin preserves KeepAlive behavior (client/src/index.tsx + the
// Uploads views). Env files (.env.dev / .env.prod) live at the repo root and are selected by
// --mode; REACT_APP_* vars are exposed to the client via envPrefix — the same surface CRA
// exposed — so no .env rename is required. @dpo-packrat/common is consumed as TypeScript
// source (not its CommonJS build): Vite compiles it as ESM, so named exports resolve in both
// the dev server and the bundle — common is pure, browser-safe constants/types with no Node deps.
export default defineConfig({
    plugins: [react({ babel: { plugins: ['react-activation/babel'] } })],
    envDir: '..',
    envPrefix: ['VITE_', 'REACT_APP_'],
    resolve: {
        alias: { '@dpo-packrat/common': path.resolve(import.meta.dirname, '../common/index.ts') },
    },
    server: { port: 3000 },
    build: { outDir: 'build', emptyOutDir: true },
    test: { environment: 'jsdom', globals: true },
});
