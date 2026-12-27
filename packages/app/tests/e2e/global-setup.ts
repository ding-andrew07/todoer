import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';

/** Builds the app once into a temporary folder, so each run tests one fixed version of the code. */
export default async function setup(): Promise<() => void> {
  const outDir = mkdtempSync(join(tmpdir(), 'todoer-e2e-'));
  await build({
    configFile: join(import.meta.dirname, '../../vite.config.ts'), logLevel: 'warn',
    build: { outDir, emptyOutDir: true, sourcemap: 'inline', minify: false },
  });
  process.env.TODOER_E2E_DIST = outDir;
  return () => rmSync(outDir, { recursive: true, force: true });
}
