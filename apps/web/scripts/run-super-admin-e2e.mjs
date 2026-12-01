import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextCli = path.join(appRoot, "node_modules", "next", "dist", "bin", "next");
const playwrightCli = path.join(appRoot, "node_modules", "@playwright", "test", "cli.js");
const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "roofora-super-admin-playwright-"));

function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not determine an available test port")));
        return;
      }
      const { port } = address;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function stopNext(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  child.kill("SIGINT");
  return waitForExit(child, 15_000);
}

async function waitForReady(child, url) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (serverError) throw serverError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Next dev server exited before becoming ready (code ${child.exitCode ?? child.signalCode})`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      if (response.status >= 200 && response.status < 500) return;
    } catch {
      // The server is still compiling or has not bound its port yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Next dev server did not become ready within 120 seconds");
}

const port = await allocatePort();
const baseURL = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [nextCli, "dev", "--hostname", "127.0.0.1", "-p", String(port)], {
  cwd: appRoot,
  env: process.env,
  stdio: "inherit",
});
let serverError;
server.once("error", (error) => {
  serverError = error;
});

let testRunner;
let exitCode = 1;
try {
  await waitForReady(server, `${baseURL}/super-admin/login`);
  const env = {
    ...process.env,
    E2E_NO_SERVER: "1",
    E2E_WEB_URL: baseURL,
  };
  testRunner = spawn(process.execPath, [
    playwrightCli,
    "test",
    "--config=playwright.super-admin.config.ts",
    `--output=${outputDir}`,
    "--reporter=list",
  ], { cwd: appRoot, env, stdio: "inherit" });
  const [code] = await once(testRunner, "close");
  exitCode = code ?? 1;
  console.log(`Playwright result artifacts: ${outputDir}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  if (testRunner && testRunner.exitCode === null && testRunner.signalCode === null) {
    testRunner.kill("SIGINT");
    if (!(await waitForExit(testRunner, 15_000))) {
      console.error("Playwright did not stop after SIGINT; no forced termination was attempted.");
      exitCode = 1;
    }
  }
  if (!(await stopNext(server))) {
    console.error("Next dev server did not stop after SIGINT; no forced termination was attempted.");
    exitCode = 1;
  }
}

console.log(`Super Admin Playwright runner exit code: ${exitCode}`);
process.exitCode = exitCode;
