import { spawnSync } from 'child_process';
import * as path from 'path';
import { fileURLToPath } from 'url';

// electron-builder treats an empty CSC_LINK as a path and tries to import the
// project folder as a certificate. GitHub Actions passes empty env vars when a
// secret is missing, so drop them before invoking the builder.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
for (const key of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_INSTALLER_LINK', 'CSC_INSTALLER_KEY_PASSWORD']) {
  if (env[key] === '') delete env[key];
}

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
