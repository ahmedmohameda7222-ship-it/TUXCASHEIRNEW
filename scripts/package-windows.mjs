import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const deployment = JSON.parse(
  readFileSync(new URL('../deployments/operations-public.json', import.meta.url), 'utf8'),
);
const env = {
  ...process.env,
  TUX_SUPABASE_URL: process.env.TUX_SUPABASE_URL || deployment.projectUrl,
  TUX_SUPABASE_PUBLISHABLE_KEY:
    process.env.TUX_SUPABASE_PUBLISHABLE_KEY || deployment.publishableKey,
  TUX_OPERATIONS_API_ORIGIN: process.env.TUX_OPERATIONS_API_ORIGIN || deployment.operationsOrigin,
  TUX_REQUIRE_PUBLIC_DEPLOYMENT: '1',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};
function run(file, args) {
  const result = spawnSync(process.execPath, [file, ...args], { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (!process.env.npm_execpath) throw new Error('Run npm run package:win.');
run(process.env.npm_execpath, ['run', 'build']);
run('node_modules/electron-builder/cli.js', ['--win', 'nsis', '--x64', '--publish', 'never']);
