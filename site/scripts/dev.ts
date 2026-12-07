/**
 * Build once, compile the browser code, and serve. `npm run dev` runs this
 * under `node --watch-path`, so any change in src/, static/ or scripts/
 * restarts it and the next page reload shows the change.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from './build.ts';
import { serve } from './serve.ts';

await build();
// Run tsc with this node rather than through npx: on Windows npx is a .cmd
// file, which execFileSync cannot start without a shell.
const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.client.json'], { stdio: 'inherit' });
serve();
