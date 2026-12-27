import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test/e2e',
  use: { baseURL: 'http://127.0.0.1:3333' },
  webServer: {
    command: 'npm run e2e-serve',
    env: { PORT: '3333' },
    url: 'http://127.0.0.1:3333',
  },
});
