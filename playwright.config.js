import { defineConfig } from '@playwright/test';

const preview = 'http://127.0.0.1:3333';
const dev = 'http://127.0.0.1:3334';

export default defineConfig({
  testDir: './test/e2e',
  projects: [
    { name: 'pages', use: { baseURL: preview } },
    { name: 'dev', use: { baseURL: dev } },
  ],
  webServer: [
    { command: 'npm run e2e-serve', env: { PORT: '3333' }, url: preview },
    { command: 'npm run dev', env: { PORT: '3334' }, url: dev },
  ],
});
