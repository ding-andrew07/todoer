import { defineConfig } from 'vitest/config';

// The random tests take a second or two alone, but far longer while browser tests keep the computer busy.
export default defineConfig({ test: { testTimeout: 30_000 } });
