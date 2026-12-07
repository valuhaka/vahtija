/**
 * Print Vahtija's release number from pyproject.toml (src/version.ts), for
 * `wrangler deploy --define VAHTI_VERSION:"…"` in `just site deploy` and
 * the deploy workflow.
 *
 *   node scripts/version.ts          # 0.2.0
 *   node scripts/version.ts --define # VAHTI_VERSION:"0.2.0"
 */
import { VERSION } from '../src/version.ts';

console.log(process.argv.includes('--define') ? `VAHTI_VERSION:${JSON.stringify(VERSION)}` : VERSION);
