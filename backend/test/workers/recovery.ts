import { createApp } from '../../src/app.js';
import { mockProvider } from '../mock.js';
const [file, slow] = process.argv.slice(2);
const { app } = await createApp({ database: file, memoryDatabase: ':memory:', provider: slow === 'slow' ? async (messages, ctx) => {
  await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, 60000); ctx.signal.addEventListener('abort', () => { clearTimeout(timer); reject(ctx.signal.reason); }, { once: true }); });
  return mockProvider(messages, ctx);
} : mockProvider });
await app.ready(); process.stdout.write('READY\n');
setInterval(() => {}, 1000);
