import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import type { Plugin } from 'vite';

const VERSION = '@@version@@';

/** Writes sw.js next to the finished files, with their names and a version that changes with any of them. */
export function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'todoer-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: 'post',
      sequential: true,
      async handler() {
        const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && !/\.map$|^sw\.js$/.test(entry.name))
          .map((entry) => `/${join(entry.parentPath, entry.name).slice(outDir.length + 1).replaceAll('\\', '/')}`)
          .sort();
        const result = await build({
          configFile: false, logLevel: 'warn', publicDir: false,
          define: { __FILES__: JSON.stringify(files), __VERSION__: JSON.stringify(VERSION) },
          build: {
            write: false, target: 'es2023',
            lib: { entry: join(import.meta.dirname, '../src/pwa/service-worker.ts'), formats: ['iife'], name: 'worker', fileName: () => 'sw.js' },
          },
        });
        const [output] = Array.isArray(result) ? result : [result];
        if (!output || !('output' in output)) throw new Error('The service worker was not built');
        const { code } = output.output[0];
        const hash = createHash('sha256').update(code);
        for (const file of files) hash.update(readFileSync(join(outDir, file)));
        writeFileSync(join(outDir, 'sw.js'), code.replaceAll(VERSION, hash.digest('hex').slice(0, 16)));
      },
    },
  };
}
