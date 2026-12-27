import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
const workflow = new URL('../.github/workflows/windows-public-release.yml', import.meta.url);
const source = () => (existsSync(workflow) ? readFileSync(workflow, 'utf8') : '');

test('publishing is manual, main-only and protected; private signer unavailable to builder and acceptance', () => {
  const text = source();
  assert.match(text, /workflow_dispatch:/);
  assert.doesNotMatch(text, /\n\s+(pull_request|push|pull_request_target):/);
  const build = text.split('  publish:')[0];
  const publish = text.split('  publish:')[1]?.split('  public-update-acceptance:')[0] ?? '';
  const acceptance = text.split('  public-update-acceptance:')[1] ?? '';
  assert.match(publish, /environment: windows-release/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publish, /contents: write/);
  assert.match(publish, /secrets\.TUX_WINDOWS_UPDATE_SIGNING_KEY/);
  for (const other of [build, acceptance])
    assert.doesNotMatch(other, /TUX_WINDOWS_UPDATE_SIGNING_KEY|contents: write/);
  for (const m of text.matchAll(/uses: (?:actions\/[\w-]+)@(\S+)/g))
    assert.match(m[1], /^[a-f0-9]{40}$/);
});
test('canonical binary verification and immutable release precede manifest publication', () => {
  const text = source();
  assert.match(text, /npm run package:win/);
  assert.match(text, /test-windows-installer-smoke\.mjs/);
  const publishScript = new URL('./publish-windows-release.sh', import.meta.url);
  assert.ok(
    existsSync(publishScript),
    'publish command must be an independently reviewable script',
  );
  const s = readFileSync(publishScript, 'utf8');
  assert.match(s, /immutable-releases/);
  assert.match(s, /--draft/);
  assert.match(s, /--json apiUrl/);
  assert.doesNotMatch(s, /--json databaseId/);
  assert.match(s, /verify-windows-update\.mjs/);
  assert.ok(
    s.indexOf('gh release edit') < s.indexOf('contents/stable.json'),
    'manifest publication is last',
  );
  assert.match(s, /release-assets\.githubusercontent\.com|verify-windows-update/);
});

test('captures a verified prior immutable release before publishing and installs that exact asset after publishing', () => {
  const text = source();
  const build = text.split('  publish:')[0];
  const acceptance = text.split('  public-update-acceptance:')[1];
  assert.match(build, /id: baseline\s*\n\s*run: node scripts\/windows-public-update-baseline\.mjs/);
  for (const field of ['version', 'sha256', 'bytes']) {
    assert.ok(build.includes(`prior-${field}: \${{ steps.baseline.outputs.${field} }}`));
    assert.ok(acceptance.includes(`\${{ needs.build.outputs.prior-${field} }}`));
  }
  const script = readFileSync(new URL('./test-windows-public-update.mjs', import.meta.url), 'utf8');
  assert.match(script, /await downloadPriorInstaller\(priorPin, bootstrap\)/);
  assert.match(script, /assert.equal\(await canUpdateBeforeStartup\(db\), false\)/);
  assert.match(script, /assert.equal\(await canUpdateBeforeStartup\(db\), true\)/);
  assert.match(script, /assert.deepEqual\(facts\(db, true\), before\)/);
  assert.doesNotMatch(
    script,
    /oldPackage\.version|run\(process\.execPath, \[npmCli, 'run', 'package:win'\]/,
  );
});
