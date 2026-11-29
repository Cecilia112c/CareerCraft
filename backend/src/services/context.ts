import type { Store } from '../db/store.js';
import type { Memory } from '../../../agents/harness/memory.js';
import type { Runtime } from '../../../agents/harness/runtime.js';
import type { Artifacts } from '../workflows/artifacts.js';
import type { Workflows } from '../workflows/engine.js';
import type { Tasks } from './tasks.js';
export type Services = { store: Store; memory: Memory; runtime: Runtime; artifacts: Artifacts; workflows: Workflows; tasks: Tasks; uploadDir: string };
