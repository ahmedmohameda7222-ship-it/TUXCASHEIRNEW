import fs from 'node:fs';
import path from 'node:path';
import * as nodeModule from 'node:module';

const adminVercelPath = 'apps/admin/vercel.json';
const menuVercelPath = 'apps/menu/vercel.json';
const operationsVercelPath = 'apps/operations/vercel.json';
const operationsApiDir = 'apps/operations/api';
const rootApiDir = 'api';
const adminDeploymentDocPath = 'apps/admin/DEPLOYMENT.md';
const operationsDeploymentDocPath = 'apps/operations/DEPLOYMENT.md';

const adminConfig = JSON.parse(fs.readFileSync(adminVercelPath, 'utf8'));
const menuConfig = JSON.parse(fs.readFileSync(menuVercelPath, 'utf8'));
const operationsConfig = JSON.parse(fs.readFileSync(operationsVercelPath, 'utf8'));
const adminDeploymentDoc = fs.readFileSync(adminDeploymentDocPath, 'utf8');
const operationsDeploymentDoc = fs.readFileSync(operationsDeploymentDocPath, 'utf8');
const permanentCiWorkflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
const apiTsconfig = JSON.parse(fs.readFileSync('tsconfig.api.json', 'utf8'));

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assertJsonEqual(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

// Admin target contract.
assertEqual(adminConfig.framework, 'vite', 'Admin Vercel framework');
assertEqual(adminConfig.installCommand, 'cd ../.. && npm ci', 'Admin Vercel install command');
assertEqual(
  adminConfig.buildCommand,
  'cd ../.. && npm run build:admin',
  'Admin Vercel build command',
);
if (adminConfig.buildCommand.toLowerCase().includes('operations')) {
  throw new Error('Admin Vercel build command must not build @tux/operations');
}
assertEqual(adminConfig.outputDirectory, 'dist', 'Admin Vercel output directory');
assertJsonEqual(
  adminConfig.git?.deploymentEnabled,
  { '**': false, main: true },
  'Admin Git deployment policy must deploy main only',
);
if (Object.prototype.hasOwnProperty.call(adminConfig.git?.deploymentEnabled ?? {}, '*')) {
  throw new Error('Admin Git deployment policy must use **, never *');
}

// File-system/API routing must happen before the SPA fallback.
const adminRoutes = Array.isArray(adminConfig.routes) ? adminConfig.routes : [];
if (
  adminRoutes.length < 3 ||
  adminRoutes[0]?.src !== '/(.*)' ||
  adminRoutes[0]?.continue !== true ||
  !adminRoutes[0]?.headers ||
  adminRoutes[1]?.handle !== 'filesystem'
) {
  throw new Error('Admin Vercel routes must preserve filesystem/API routes before SPA fallback');
}
const spaFallback = adminRoutes.at(-1);
assertEqual(spaFallback?.src, '/(.*)', 'Admin SPA fallback source');
assertEqual(spaFallback?.dest, '/index.html', 'Admin SPA fallback destination');

if (Object.prototype.hasOwnProperty.call(adminConfig, 'crons')) {
  throw new Error('Admin Vercel deployment contract must not register Cron Jobs');
}

// Vercel executes Admin API functions as Node ESM. Relative production imports
// must include a runtime extension so transpiled .js files resolve under Node.
for (const directory of ['apps/admin/api', 'apps/admin/server']) {
  for (const fileName of collectTsFiles(directory)) {
    if (fileName.endsWith('.test.ts') || fileName.includes('.source.test.')) continue;
    const absolutePath = path.join(directory, fileName);
    const source = fs.readFileSync(absolutePath, 'utf8');
    const relativeSpecifiers = [
      ...source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g),
    ]
      .map((match) => match[1])
      .filter((specifier) => specifier?.startsWith('.'));
    for (const specifier of relativeSpecifiers) {
      if (!/\.(?:js|mjs|cjs|json)$/.test(specifier)) {
        throw new Error(
          `Admin Node ESM production import must include a runtime extension: ${absolutePath} -> ${specifier}`,
        );
      }
    }
  }
}

// Admin Serverless Functions must not runtime-import the source-only
// @tux/admin-contracts workspace package. Type-only imports are erased safely.
for (const directory of ['apps/admin/api', 'apps/admin/server']) {
  for (const fileName of collectTsFiles(directory)) {
    if (fileName.endsWith('.test.ts') || fileName.includes('.source.test.')) continue;
    const absolutePath = path.join(directory, fileName);
    const source = fs.readFileSync(absolutePath, 'utf8');
    if (/import\s+(?!type\b)[^;]*?from\s+['"]@tux\/admin-contracts['"]/gs.test(source)) {
      throw new Error(
        `Admin Vercel runtime code must use @tux/admin-contracts only through type-only imports: ${absolutePath}`,
      );
    }
  }
}

// For Node 20 compatibility, use installed TypeScript if the built-in parser
// is unavailable. CI checkout-only jobs use Node 24 and need no installation.
const legacyTypeScript =
  typeof nodeModule.stripTypeScriptTypes === 'function'
    ? null
    : (await import('typescript')).default;

function stripRuntimeTypes(source) {
  if (typeof nodeModule.stripTypeScriptTypes === 'function') {
    return nodeModule.stripTypeScriptTypes(source, { mode: 'transform' });
  }
  return legacyTypeScript.transpileModule(source, {
    compilerOptions: {
      module: legacyTypeScript.ModuleKind.ESNext,
      target: legacyTypeScript.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText;
}

// Strip type-only syntax with Node's built-in TypeScript parser, so the guard
// also works in checkout-only CI jobs that deliberately do not run npm ci.
// Inspect the resulting runtime imports, including side effects and import().
const adminManifest = JSON.parse(fs.readFileSync('apps/admin/package.json', 'utf8'));
const packagedSources = adminConfig.functions?.['api/**/*.ts']?.includeFiles;
if (typeof packagedSources !== 'string') {
  throw new Error('Admin Vercel functions includeFiles must be a single glob string');
}
// includeFiles must remain a single Vercel glob; allow an outer brace list of
// independent source patterns (nested domain src/dist braces stay intact).
function splitIncludeFiles(pattern) {
  if (!pattern.startsWith('{') || !pattern.endsWith('}')) return [pattern];
  const result = [];
  let depth = 0;
  let start = 1;
  for (let i = 1; i < pattern.length - 1; i++) {
    if (pattern[i] === '{') depth++;
    if (pattern[i] === '}') depth--;
    if (pattern[i] === ',' && depth === 0) {
      result.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  result.push(pattern.slice(start, -1));
  return result;
}
const includes = splitIncludeFiles(packagedSources);
if (!includes.includes('server/reports/assets/*.ttf')) {
  throw new Error('Admin report PDF fonts must be packaged in server functions');
}
for (const name of [
  'Inter-Regular.ttf',
  'Inter-Bold.ttf',
  'NotoSansArabic-Regular.ttf',
  'Inter-LICENSE.txt',
  'NotoSansArabic-LICENSE.txt',
]) {
  if (!fs.statSync(`apps/admin/server/reports/assets/${name}`).size) {
    throw new Error(`Missing or empty licensed report font asset: ${name}`);
  }
}

function assertRuntimeWorkspaceImport(specifier, sourcePath) {
  if (!specifier.startsWith('@tux/')) return;
  const match = /^(@tux\/[^/]+)/.exec(specifier);
  if (!match) throw new Error(`Invalid workspace import: ${specifier}`);
  const packageName = match[1];
  if (packageName === '@tux/admin-contracts') {
    throw new Error(`Runtime import of type-only Admin contracts: ${sourcePath}`);
  }
  if (!Object.hasOwn(adminManifest.dependencies ?? {}, packageName)) {
    throw new Error(`Undeclared Admin runtime workspace dependency ${packageName}: ${sourcePath}`);
  }
  const packageDirectory = packageName.slice('@tux/'.length);
  const manifestPath = `packages/${packageDirectory}/package.json`;
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Unknown Admin runtime workspace package: ${packageName}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (/\.ts["']/.test(JSON.stringify(manifest.exports ?? {}))) {
    const sourcePattern = `../../packages/${packageDirectory}/src/**`;
    const packagePattern = `../../packages/${packageDirectory}/{src,dist}/**`;
    if (!includes.includes(sourcePattern) && !includes.includes(packagePattern)) {
      throw new Error(
        `Missing Admin Vercel runtime source packaging for ${packageName}: ${sourcePattern}`,
      );
    }
    if (packageName === '@tux/domain') {
      const distPattern = `../../packages/${packageDirectory}/dist/**`;
      if (!includes.includes(distPattern) && !includes.includes(packagePattern)) {
        throw new Error(`Missing compiled Admin domain runtime packaging: ${distPattern}`);
      }
    }
  }
}

for (const directory of ['apps/admin/api', 'apps/admin/server']) {
  for (const fileName of collectTsFiles(directory)) {
    if (fileName.endsWith('.test.ts') || fileName.includes('.source.test.')) continue;
    const filePath = path.join(directory, fileName);
    const runtimeSource = stripRuntimeTypes(fs.readFileSync(filePath, 'utf8'));
    // Type-only named imports become `import {} from ...`: these are inert.
    for (const match of runtimeSource.matchAll(
      /\bimport\s+(?!\()(?:([^;]*?)\s+from\s+)?['"](@tux\/[^'"]+)['"]/gs,
    )) {
      const bindings = match[1]?.trim();
      if (bindings && /^\{\s*\}$/.test(bindings)) continue;
      assertRuntimeWorkspaceImport(match[2], filePath);
    }
    for (const match of runtimeSource.matchAll(
      /\bexport\s+(\*|\{[^}]*\})\s+from\s+['"](@tux\/[^'"]+)['"]/g,
    )) {
      if (/^\{\s*\}$/.test(match[1])) continue;
      assertRuntimeWorkspaceImport(match[2], filePath);
    }
    for (const match of runtimeSource.matchAll(/\bimport\s*\(\s*['"](@tux\/[^'"]+)['"]/g)) {
      assertRuntimeWorkspaceImport(match[1], filePath);
    }
  }
}

// The repository root must not carry a Vercel project contract after Operations cutover.
if (fs.existsSync('vercel.json')) {
  throw new Error('Repository root vercel.json must be absent after Operations cutover');
}

// App-local Operations contract is the complete Operations deployment authority.
const expectedOperations = {
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: 'vite',
  installCommand: 'cd ../.. && npm ci',
  buildCommand: 'cd ../.. && npm run build -w @tux/operations',
  outputDirectory: 'dist',
  functions: {
    'api/**/*.ts': {
      includeFiles: '../../packages/{domain,application}/src/**',
    },
  },
  headers: [
    {
      source: '/(.*)',
      headers: [
        {
          key: 'Content-Security-Policy',
          value:
            "frame-ancestors 'none'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
        },
        {
          key: 'X-Frame-Options',
          value: 'DENY',
        },
        {
          key: 'X-Content-Type-Options',
          value: 'nosniff',
        },
        {
          key: 'Referrer-Policy',
          value: 'no-referrer',
        },
        {
          key: 'Permissions-Policy',
          value: 'camera=(), microphone=(self), geolocation=(self)',
        },
      ],
    },
  ],
  rewrites: [
    {
      source: '/api/operations-purchases',
      destination: '/api/operations-inventory?route=purchases',
    },
    { source: '/api/device-bootstrap', destination: '/api/device?route=device-bootstrap' },
    { source: '/api/device-enroll', destination: '/api/device?route=device-enroll' },
    { source: '/api/device-session', destination: '/api/device?route=device-session' },
    { source: '/api/worker-auth', destination: '/api/worker?route=worker-auth' },
    {
      source: '/api/worker-menu-layout',
      destination: '/api/worker?route=worker-menu-layout',
    },
    {
      source: '/api/worker-ui-preferences',
      destination: '/api/worker?route=worker-ui-preferences',
    },
  ],
  crons: [
    {
      path: '/api/whatsapp-media-retention',
      schedule: '17 3 * * *',
    },
  ],
  git: {
    deploymentEnabled: {
      '**': false,
      main: true,
    },
  },
  ignoreCommand: 'if [ "$VERCEL_GIT_COMMIT_REF" = "main" ]; then exit 1; else exit 0; fi',
};
assertJsonEqual(
  operationsConfig,
  expectedOperations,
  'App-local Operations Vercel deployment contract changed unexpectedly',
);
if (operationsConfig.buildCommand.toLowerCase().includes('admin')) {
  throw new Error('Operations Vercel build command must not build Admin');
}

function collectTsFiles(directory, baseDirectory = directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return collectTsFiles(absolutePath, baseDirectory);
      }
      if (!entry.isFile() || !entry.name.endsWith('.ts')) {
        return [];
      }
      return [path.relative(baseDirectory, absolutePath).split(path.sep).join('/')];
    })
    .sort();
}

const adminApiFiles = collectTsFiles('apps/admin/api');
if (adminApiFiles.length > 12) {
  throw new Error(
    `Admin Vercel deployment exceeds the Hobby Serverless Function limit: ${adminApiFiles.length} > 12`,
  );
}
const adminApiTestFiles = adminApiFiles.filter((fileName) => fileName.endsWith('.test.ts'));
if (adminApiTestFiles.length > 0) {
  throw new Error(
    `Admin test files must live outside apps/admin/api so Vercel does not deploy them as Functions: ${adminApiTestFiles.join(', ')}`,
  );
}
const adminCronApiFiles = adminApiFiles.filter((fileName) => fileName.startsWith('cron/'));
if (adminCronApiFiles.length > 0) {
  throw new Error(
    `Admin Vercel cron endpoints must be absent while Cron Jobs are disabled: ${adminCronApiFiles.join(', ')}`,
  );
}

const rootApiFiles = collectTsFiles(rootApiDir);
const operationsApiFiles = collectTsFiles(operationsApiDir);
const consolidatedOperationsRoutes = {
  'device.ts': ['device-bootstrap.ts', 'device-enroll.ts', 'device-session.ts'],
  'worker.ts': ['worker-auth.ts', 'worker-menu-layout.ts', 'worker-ui-preferences.ts'],
};
const consolidatedRootApiFiles = new Set(Object.values(consolidatedOperationsRoutes).flat());
const passthroughRootApiFiles = rootApiFiles.filter(
  (fileName) => !consolidatedRootApiFiles.has(fileName),
);
const expectedOperationsApiFiles = [
  ...passthroughRootApiFiles,
  ...Object.keys(consolidatedOperationsRoutes),
].sort();

assertJsonEqual(
  operationsApiFiles,
  expectedOperationsApiFiles,
  'Operations app-local API entrypoints must preserve passthrough routes and approved dispatchers',
);
if (operationsApiFiles.length > 12) {
  throw new Error(
    `Operations Vercel deployment exceeds the Hobby Serverless Function limit: ${operationsApiFiles.length} > 12`,
  );
}

for (const fileName of passthroughRootApiFiles) {
  const wrapperPath = path.join(operationsApiDir, fileName);
  const source = fs.readFileSync(wrapperPath, 'utf8').trim();
  const rootModulePath = path.join(rootApiDir, fileName.slice(0, -3));
  let relativeImport = path
    .relative(path.dirname(wrapperPath), rootModulePath)
    .split(path.sep)
    .join('/');
  if (!relativeImport.startsWith('.')) {
    relativeImport = `./${relativeImport}`;
  }
  assertEqual(
    source,
    `export { default } from '${relativeImport}.js';`,
    `Operations API entrypoint ${fileName}`,
  );
}

for (const [dispatcherFile, routedFiles] of Object.entries(consolidatedOperationsRoutes)) {
  const source = fs.readFileSync(path.join(operationsApiDir, dispatcherFile), 'utf8');
  for (const routedFile of routedFiles) {
    const routeName = routedFile.slice(0, -3);
    if (!source.includes(`../../../api/${routeName}.js`)) {
      throw new Error(
        `Operations dispatcher ${dispatcherFile} must import root handler ${routeName} with an explicit .js runtime extension`,
      );
    }
    if (!source.includes(`'${routeName}'`)) {
      throw new Error(`Operations dispatcher ${dispatcherFile} must route key ${routeName}`);
    }
  }
}

if (!apiTsconfig.include?.includes('apps/operations/api/**/*.ts')) {
  throw new Error('Root API typecheck must include apps/operations/api/**/*.ts');
}

// Preserve the proven Menu app-local deployment boundary.
assertEqual(menuConfig.framework, 'vite', 'Menu Vercel framework');
assertEqual(menuConfig.installCommand, 'cd ../.. && npm ci', 'Menu Vercel install command');
assertEqual(menuConfig.buildCommand, 'cd ../.. && npm run build:menu', 'Menu Vercel build command');
assertEqual(menuConfig.outputDirectory, 'dist', 'Menu Vercel output directory');
assertJsonEqual(
  menuConfig.git?.deploymentEnabled,
  { '**': false, main: true },
  'Menu Git deployment policy',
);

// Final deployment docs must describe isolated app-local project contracts.
for (const requiredText of [
  'repository root `/vercel.json` is absent',
  'Root Directory: `apps/admin`',
  'Include source files outside Root Directory',
  'cd ../.. && npm ci',
  'cd ../.. && npm run build:admin',
  'Output Directory: `dist`',
  'Production acceptance requires reviewed migrations',
]) {
  if (!adminDeploymentDoc.includes(requiredText)) {
    throw new Error(`Admin deployment docs missing isolated-project statement: ${requiredText}`);
  }
}
for (const requiredText of [
  'Cutover status: complete',
  'Root Directory: `apps/operations`',
  'Include source files outside Root Directory',
  'cd ../.. && npm ci',
  'cd ../.. && npm run build -w @tux/operations',
  'Output Directory: `dist`',
  'dpl_9M6i179C83S6Hzry2rumFm9Tqx68',
  'repository-root `/vercel.json` is absent',
]) {
  if (!operationsDeploymentDoc.includes(requiredText)) {
    throw new Error(
      `Operations deployment docs missing completed-cutover statement: ${requiredText}`,
    );
  }
}

// The retired Admin Foundation workflow must not be an executable dependency.
// Fast CI now runs on every PR to main, with changed-file-aware checks; it is
// intentionally NOT limited to a list of deployment paths in the trigger.
const permanentTriggers = permanentCiWorkflow.split('\npermissions:')[0] ?? '';
if (
  !permanentTriggers.includes('pull_request:') ||
  !permanentTriggers.includes('branches: [main, integration/tux-operations-v2]') ||
  /^ {4}paths:/m.test(permanentTriggers) ||
  !permanentCiWorkflow.includes('node scripts/ci-fast-scope.mjs')
) {
  throw new Error('Permanent CI must run for all main-targeted PRs and select affected checks.');
}

console.log('Admin/Menu/Operations Vercel isolation contracts passed.');
