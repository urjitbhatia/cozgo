// Browser tests for the cozgo viewer. Run from this folder: npm test
// The viewer is started from the repo root on fixed ports, one server per mode.
const { defineConfig } = require('@playwright/test');

const td = 'internal/profile/testdata';
const serve = (port, files) => ({
  command: `go run ./cmd/cozgo view -no-open -addr 127.0.0.1:${port} ${files}`,
  cwd: '..',
  url: `http://127.0.0.1:${port}/`,
  reuseExistingServer: false,
  timeout: 120_000,
});

module.exports = defineConfig({
  testDir: './tests',
  fullyParallel: true,
  reporter: [['list']],
  use: { trace: 'off', colorScheme: 'dark' },
  webServer: [
    serve(7181, `${td}/synthetic-before.coz ${td}/synthetic-after.coz`),
    serve(7182, `${td}/synthetic-before.coz`),
  ],
});
