import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
// Apart from dist/, and inside node_modules so it's never committed
export const BUILD_DIR = fileURLToPath(new URL('../node_modules/.cache/browser-tests', import.meta.url));

// The tests run against a production build. Mode "test" leaves the private keywords file out, like the unit tests.
export default async function globalSetup() {
  await build({ root: ROOT, mode: 'test', logLevel: 'warn', build: { outDir: BUILD_DIR, emptyOutDir: true, chunkSizeWarningLimit: 2000 } });
}
