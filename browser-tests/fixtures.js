// The browser tests' `test`: every test gets its own server, database and browser, and never reaches the real ones.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { BUILD_DIR, ROOT } from './globalSetup.js';

// The evening of the month's last day, already the next month in UTC
export const NOW = '2026-03-31T19:00:00-10:00';
export const TODAY = '2026-03-31';

const FIRST_PORT = 5300;

// The server's settings come from the environment and from .env.local in the folder it's started from (vite.config.js),
// so it starts in an empty folder without any of them: no keys for Plaid or Claude, no notifications, and a database
// that isn't the user's.
function serverEnv(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PLAID|MONEYLENS|ANTHROPIC)_/.test(k)));
  return { ...env, XDG_CONFIG_HOME: dir, MONEYLENS_DB: join(dir, 'test.db'), PLAID_TOKEN_FILE: join(dir, 'tokens.json') };
}

async function startServer(dir, port) {
  const child = spawn(process.execPath, [
    join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', ROOT,
    '--config', join(ROOT, 'vite.config.js'), '--outDir', BUILD_DIR, '--port', String(port), '--strictPort',
  ], { cwd: dir, env: serverEnv(dir) });
  // Waits for this server's own message: another program on the port would answer a request too
  await new Promise((resolve, reject) => {
    let output = '';
    const read = (chunk) => {
      output += chunk;
      if (output.includes('Local')) resolve();
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', reject);
    child.on('exit', () => reject(new Error(`The test server didn't start:\n${output}`)));
  });
  return child;
}

export const test = base.extend({
  // { url, api(name, body), seed(data), stored() }
  server: async ({}, use, testInfo) => { // eslint-disable-line no-empty-pattern -- Playwright needs the braces
    const dir = await mkdtemp(join(tmpdir(), 'moneylens-test-'));
    const port = FIRST_PORT + testInfo.parallelIndex;
    const child = await startServer(dir, port);
    const url = `http://localhost:${port}`;
    const api = async (name, body = {}) => {
      const res = await fetch(`${url}/api/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(`${name}: ${json.error?.message}`);
      return json;
    };
    const stored = async () => (await api('data/load')).data;
    // Saves on top of whatever is there, like another window would
    const seed = async (data) => api('data/save', { baseRev: (await api('data/load')).rev || 0, data });

    await use({ url, api, seed, stored });

    if (child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(dir, { recursive: true, force: true });
  },

  baseURL: async ({ server }, use) => use(server.url),

  // Every window of the test: a fixed date, nothing loaded from other sites, and no errors in the page
  context: async ({ context, server }, use) => {
    const problems = [];
    await context.clock.install({ time: new Date(NOW) });
    await context.route((url) => url.origin !== server.url && url.protocol.startsWith('http'), (route) => {
      const { hostname } = new URL(route.request().url());
      if (hostname === 'fonts.googleapis.com' || hostname === 'fonts.gstatic.com') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      problems.push(`Request to another site: ${hostname}`);
      return route.abort();
    });
    context.on('weberror', (e) => problems.push(e.error().message));
    context.on('console', (msg) => {
      // The browser logs refused requests itself; tests that make some check what the page shows
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) problems.push(msg.text());
    });
    await use(context);
    expect(problems, 'errors in the page').toEqual([]);
  },
});

export { expect };

// Labels in most forms aren't tied to their field, so find it through the group they share
export const field = (scope, label) => scope.locator('.form-group')
  .filter({ has: scope.page().locator('label', { hasText: label }) })
  .locator('input, select, textarea');

export const summary = (page, label) => page.locator('.summary-card')
  .filter({ has: page.locator('.summary-label', { hasText: new RegExp(`^${label}$`) }) })
  .locator('.summary-value');
