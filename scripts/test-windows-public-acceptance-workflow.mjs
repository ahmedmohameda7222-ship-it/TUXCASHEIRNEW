import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const workflow = readFileSync(
  new URL('../.github/workflows/windows-public-update-acceptance.yml', import.meta.url),
  'utf8',
);
const script = readFileSync(new URL('./test-windows-public-update.mjs', import.meta.url), 'utf8');

test('native acceptance is restricted to the same-repo QA PR and exact approved public release', () => {
  assert.match(workflow, /pull_request:\s*\n\s*branches: \[main\]/);
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.head_ref == 'qa\/windows-public-update-acceptance-019'/);
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /APPROVED_VERSION: '0\.1\.9'/);
  assert.match(workflow, /APPROVED_SHA256: '6bec4cf9b09a968f142f8a97a4fbcecc980661631eacd21e94076cea1de41315'/);
  assert.doesNotMatch(workflow, /pull_request_target|workflow_dispatch|contents: write|secrets\.|environment:|GH_TOKEN|publish-windows-release\.sh|gh release/);
  for (const match of workflow.matchAll(/uses: actions\/[\w-]+@(\S+)/g)) {
    assert.match(match[1], /^[a-f0-9]{40}$/);
  }
});

test('native fixture defers on unknown schema, boots real installed prior PIN, preserves facts, then upgrades', () => {
  const defers = script.indexOf('assert.equal(await canUpdateBeforeStartup(db), false)');
  const firstPin = script.indexOf('const initialPin = await app.firstWindow');
  const preserved = script.indexOf('assert.deepEqual(facts(db), provisioned)');
  const initialized = script.indexOf("assert.deepEqual(draftTables(db), ['order_drafts', 'parked_order_drafts'])");
  const eligible = script.indexOf('assert.equal(await canUpdateBeforeStartup(db), true)');
  const secondLaunch = script.indexOf('const closed = app.waitForEvent');
  assert.ok(defers > 0 && defers < firstPin && firstPin < preserved && preserved < initialized && initialized < eligible && eligible < secondLaunch);
  assert.match(script, /assert.equal\(initial.version, prior\)/);
  assert.match(script, /assert.equal\(await realpath\(initial.userData\), await realpath\(profile\)\)/);
  assert.match(script, /assert.deepEqual\(facts\(join\(profile, 'update-backups', backups\[0\]\), true\), before\)/);
  assert.match(script, /assert.equal\(await fileSha256\(downloaded\), process\.env\.APPROVED_SHA256\)/);
  assert.doesNotMatch(script, /db\.exec\(|db\.prepare\([^\n]*(?:INSERT|UPDATE|DELETE|DROP TABLE)/i);
});
