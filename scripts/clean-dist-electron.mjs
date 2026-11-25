import { rm } from 'fs/promises';
import { fileURLToPath } from 'url';

// TypeScript does not delete outputs for source files that were removed. Wipe the
// compiled main process so deleted remote/resolver backends cannot ship by accident.
const target = fileURLToPath(new URL('../dist-electron', import.meta.url));
await rm(target, { recursive: true, force: true });
