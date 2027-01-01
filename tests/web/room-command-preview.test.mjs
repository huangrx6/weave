import assert from 'node:assert/strict';
import test from 'node:test';
import { commandReferences, previewRoomCommand as preview } from '../../web/src/features/team/room-command-preview.ts';

test('room command previews surface files, line ranges and literal search terms', () => {
  assert.deepEqual(preview("sed -n '901,965p' electron/main/domains/team/threads.cjs"), {
    kind: 'read', prefix: '读取文件', detail: 'threads.cjs · 第 901–965 行',
  });
  assert.equal(preview('cat "project files/quick start.md"').detail, 'quick start.md');
  assert.equal(preview("rg -n -A8 'hello; world|test' src | head -n 10").detail, 'hello; world|test');
  assert.equal(preview('rg -n -g "*.ts" "import|require" src').detail, 'import|require');
  assert.equal(preview('git --no-optional-locks status --short --branch').detail, '工作区状态');
  assert.equal(preview('find . -type f -name "*.yml"').detail, '*.yml');
  assert.equal(preview('tail -60 logs/console.log | cut -c1-230').detail, 'console.log');
});

test('a compound inspection remains one summary with the original order of operations', () => {
  assert.deepEqual(preview("pwd; git status -sb; ls -A; rg --files -g 'AGENTS.md'"), {
    kind: 'inspect', prefix: '查看工作区', detail: '当前路径 · Git 状态 · 目录内容 · 文件列表',
  });
  assert.equal(preview('cat README.md; echo ---; cat pom.xml | head -160 && echo --- && cat README.md').detail,
    'README.md · pom.xml · README.md');
  assert.equal(preview('git status --short | head -40; echo ---; git branch -a').detail, '工作区状态 · 分支列表');
  assert.equal(preview("sed -n '1,8p' src/a.ts && cat src/b.ts").detail, 'a.ts · 第 1–8 行 · b.ts');
});

test('unknown, mixed, truncated and modifying commands never receive inspection labels', () => {
  for (const command of [
    '', 'pnpm test', 'git add .', 'git diff --output=changes.patch', 'git branch branch-name',
    'cat foo && pnpm run build', 'pwd; git status; touch bar', 'rg --pre helper text src',
    'cat foo > bar', "sed -i 's/A/B/g' foo", 'rg needle | xargs touch', 'ls $(touch new)',
    'pwd\ncat file', 'cat `pwd`', "rg 'unclosed", 'cat file || ls', 'ls; ', 'ls ' + 'f'.repeat(4100),
    'cat README.md && rg --files -g AGENTS…', 'find . -name "*.tmp" -delete',
  ]) assert.equal(preview(command), undefined, command);
});

test('realistic mixed commands keep the concrete target, including quoted paths, PIDs and logs', () => {
  assert.equal(preview('echo "== settings ==" && cat config/dev.yml 2>/dev/null').detail, 'dev.yml');
  assert.equal(preview('lsof -a -p 1234 -d cwd 2>/dev/null | tail -2').detail, 'PID 1234');
  assert.equal(preview("awk '/start/{f=1} f' logs/console.log").prefix, '查看日志');
  assert.equal(preview("grep -aoE '<configuration[^>]*>' pom.xml").detail, 'pom.xml');
  assert.equal(preview('java -version 2>&1; echo ---; mvn -version 2>&1').detail, 'java · mvn');
  assert.equal(commandReferences('cat config/dev.yml; custom-check path/pom.xml'), 'dev.yml、pom.xml');
  assert.equal(commandReferences('ps -p 1234 -o command | cut -c1-50; custom-check'), 'PID 1234');
});
