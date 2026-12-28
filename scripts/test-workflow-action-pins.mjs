import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const immutable =
  /^(?:[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[a-f0-9]{40}|docker:\/\/[^\s]+@sha256:[a-f0-9]{64}|\.\/[^\s]+)$/;
function checkWorkflow(source, name) {
  let total = 0;
  for (const [index, line] of source.split('\n').entries()) {
    // All uses declarations must be one static scalar (including reusable
    // workflows). Reject expressions, folded scalars and inline collections.
    if (!/(^|[\s{,'"])(?:uses|['"]uses['"])\s*:/.test(line) || line.trimStart().startsWith('#'))
      continue;
    const match = line.match(/^\s*(?:-\s+)?uses\s*:\s*([^#]+?)(?:\s+#.*)?\s*$/);
    assert.ok(match, `${name}:${index + 1}: uses must be a static scalar`);
    const value = match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    assert.match(
      value,
      immutable,
      `${name}:${index + 1}: pin external action/workflow/image by digest`,
    );
    total++;
  }
  return total;
}

test('rejects mutable tags, branches, expressions and non-scalar uses', () => {
  for (const line of [
    '- uses: actions/checkout@v7',
    '- uses: denoland/setup-deno@v2',
    '- uses: ${{ vars.ACTION }}',
    '- uses: >',
    '{uses: actions/checkout@v7}',
    "'uses': actions/checkout@v7",
  ])
    assert.throws(() => checkWorkflow(line, 'fixture'));
  assert.equal(
    checkWorkflow(
      '- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
      'fixture',
    ),
    1,
  );
  assert.equal(checkWorkflow('- uses: ./local/action', 'fixture'), 1);
});

test('all repository workflow actions and reusable workflows use immutable refs', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/.test(file));
  assert.ok(files.length > 0);
  let total = 0;
  for (const file of files)
    total += checkWorkflow(readFileSync(new URL(file, directory), 'utf8'), file);
  assert.ok(total > 0);
});
