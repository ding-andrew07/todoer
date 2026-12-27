/**
 * Runs a server with sample data for trying things out by hand, kept only in memory:
 *   node packages/app/tests/e2e/demo.ts 4510
 * Then, in another terminal, the app with live reload:
 *   TODOER_API=http://127.0.0.1:4510 PORT=5180 npm run dev -w packages/app
 */
import { createServer } from '../../../server/src/index.ts';
import { readNow } from '../../src/data/clock.ts';
import { sampleSeed } from './seed.ts';

const port = Number(process.argv[2] ?? 4500);
const server = await createServer({ dbPath: ':memory:', host: '127.0.0.1', port });
server.sync({ deviceId: 'seed', cursor: 0, patches: sampleSeed(readNow(), new Date().toISOString()).patches });
console.log(`Sample data at ${server.url}`);
