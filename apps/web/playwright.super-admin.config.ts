import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
const baseUrl = new URL(baseURL);
const webServerHost = baseUrl.hostname;
const webServerPort = baseUrl.port || "3000";
const channel = process.env.E2E_BROWSER_CHANNEL;
const executablePath = process.env.E2E_BROWSER_EXECUTABLE_PATH;
const browserOptions = {
  ...(channel ? { channel } : {}),
  ...(executablePath ? { launchOptions: { executablePath } } : {}),
};
const desktop = { ...devices["Desktop Chrome"], ...browserOptions };
const phone = { ...devices["Pixel 7"], ...browserOptions };

// The Super Admin spec stubs its API responses, so it only needs the web app.
// The complete E2E suite continues to use playwright.config.ts and its real API/MongoDB services.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "super-admin.spec.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: desktop },
    { name: "phone", use: phone },
  ],
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: `node ./node_modules/next/dist/bin/next dev --hostname ${webServerHost} -p ${webServerPort}`,
        url: `${baseURL}/super-admin/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
