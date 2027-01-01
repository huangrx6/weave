import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkDurable } from '../../scripts/upgrades/check-durable.mjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const pins = { ...pkg.dependencies, ...pkg.devDependencies };
const core = '@earendil-works/pi-durable';
const next = '999.0.0';

async function check(args, tags) {
  const calls = [];
  const lines = [];
  const code = await checkDurable(args, {
    log: line => lines.push(line),
    async exec(command, argv, options) {
      calls.push({ command, argv, options });
      if (command === 'tar') return { stdout: `## [${next}]\nNew\n## [${pins[core]}]\nOld` };
      if (argv[0] === 'pack') {
        fs.writeFileSync(path.join(argv[argv.indexOf('--pack-destination') + 1], 'test.tgz'), '');
        return { stdout: 'test.tgz' };
      }
      return { stdout: JSON.stringify(tags(argv[1])) };
    },
  });
  return { code, calls, output: lines.join('\n') };
}

test('help returns before any registry lookup', async () => {
  const { code, calls, output } = await check(['--help', '--check']);
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  assert.match(output, /--check.*2/);
});

test('confirmed versions use bounded lookups and leave no registry cache', async () => {
  const { code, calls, output } = await check(['--check'], name => ({ latest: pins[name] }));
  assert.equal(code, 0);
  assert.match(output, /没有需要处理的更新/);
  assert.ok(calls.some(({ argv }) => argv[1] === core));
  for (const { command, argv, options } of calls) {
    assert.equal(command, 'npm');
    assert.equal(argv[0], 'view');
    assert.ok(argv.includes('--fetch-retries=0'));
    assert.ok(options.timeout > 0 && options.timeout <= 10000);
    assert.ok(argv.includes('--cache'));
    assert.equal(fs.existsSync(argv[argv.indexOf('--cache') + 1]), false);
  }
});

test('an unavailable registry never reports current versions or leaks npm diagnostics', async () => {
  const offline = () => { throw new Error('private-registry-URL'); };
  const { code, output } = await check(['--check'], offline);
  assert.equal(code, 2);
  assert.match(output, /无法确认/);
  assert.doesNotMatch(output, /已是最新|没有需要处理的更新|private-registry-URL/);
  assert.equal((await check([], offline)).code, 0);
});

test('a confirmed update retains its changelog even when another tag is missing or invalid', async () => {
  const tags = name => ({ latest: name === core ? next : pins[name] });
  const updated = await check(['--check', '--json'], tags);
  assert.equal(updated.code, 1);
  const report = JSON.parse(updated.output);
  assert.equal(report.unknownCount, 0);
  assert.equal(report.updatedCount, 1);
  const entry = report.results.find(item => item.package === core);
  assert.deepEqual(entry.sections, [{ version: next, text: `## [${next}]\nNew` }]);
  const partial = await check(['--check', '--json'], name => {
    if (name === '@earendil-works/pi-ai') return {};
    if (name === '@earendil-works/chord') return { latest: 'unknown' };
    return tags(name);
  });
  assert.equal(partial.code, 2);
  const mixed = JSON.parse(partial.output);
  assert.equal(mixed.unknownCount, 2);
  assert.equal(mixed.results.filter(item => item.latest === null).length, 2);
  assert.equal(mixed.updatedCount, 1);
  assert.deepEqual(mixed.results.find(item => item.package === core), entry);
});
