import assert from 'node:assert/strict';
import test from 'node:test';
import { roomToolFinding } from '../../web/src/features/team/room-tool-finding.ts';

function finding(command, output, status = 'completed') {
  return roomToolFinding({ id: 'item', name: 'bash', arguments: { command }, status, output });
}

test('only explicit tool results produce findings, including partial test failures', () => {
  assert.equal(finding('pnpm test', '# pass 26\n# fail 1', 'failed'), '26 项测试通过，1 项失败');
  assert.equal(finding('node --test src/*', 'ℹ pass 8\r\nℹ fail 0'), '8 项测试通过');
  assert.equal(finding('git status --short', ' M .env'), '工作区有未提交的改动');
  assert.equal(finding('git status -sb', '## main\n?? private-key'), '工作区有未提交的改动');
  assert.equal(finding('git status', 'nothing to commit, working tree clean'), '工作区干净');
  assert.equal(finding('lsof -nPiTCP', 'node 123 user 27u IPv4 TCP *:8039 (LISTEN)'), '端口 8039 有进程监听');
  assert.equal(finding('java -version 2>&1; mvn -v', 'openjdk version "17.0.19"\nApache Maven 3.9.16 (build)'),
    'Java 17.0.19，Maven 3.9.16');
  assert.equal(roomToolFinding({ id: 'item', name: 'command_execution', status: 'completed',
    output: 'Apache Maven 3.9.16\nJava version: 21.0.1, vendor: example' }, 'mvn -v'), 'Java 21.0.1，Maven 3.9.16');
});

test('an explicit empty result is distinct from missing, skipped and truncated output', () => {
  const result = (name, output) => roomToolFinding({ id: 'item', name, status: 'completed', output });
  assert.equal(result('grep', 'No matches.'), '未找到匹配的内容');
  assert.equal(result('find', 'No matching files.'), '未找到匹配的文件');
  assert.equal(result('ls', '(empty)'), '目录为空');
  assert.equal(result('read', 'No matching files.'), '');
  assert.equal(result('grep', 'No matches.\nSkipped 2 lines longer than 4096 characters.'), '');
  assert.equal(result('find', ''), '');
  assert.equal(finding('git status --short', ''), '');
  assert.equal(finding('pnpm test', '# fail 0'), '');
  assert.equal(finding('pnpm test', '# pass 1\n# fail 0\n# pass 2\n# fail 1'), '');
  assert.equal(finding('pnpm test', '# pass 23\n# fail 0', 'running'), '');
  assert.equal(finding('cat log', '# pass 23\n# fail 0'), '');
  assert.equal(finding('mvn -v; cat example.txt', 'Apache Maven 3.0.0'), '');
  assert.equal(finding('lsof -nPiTCP', 'node 123 user 27u IPv4 TCP *:98765 (LISTEN)'), '');
  assert.equal(finding('git status; cat example.txt', ' M something'), '');
});

test('failure hints never echo filenames, arguments, command fragments or unrecognized stderr', () => {
  const error = 'cat: /private/.credentials: No such file or directory';
  assert.equal(finding('cat .credentials', error, 'failed'), '找不到文件或目录');
  assert.equal(finding('cat .credentials', error), '');
  assert.equal(finding('run', 'zsh: command not found: private', 'failed'), '找不到命令');
  assert.equal(finding('run', 'Permission denied: secret', 'failed'), '权限不足');
  assert.equal(finding('run', 'TOKEN=example', 'failed'), '');
  assert.equal(roomToolFinding({ id: 'i', name: 'browser_type', arguments: { command: 'git status -s' },
    output: ' M password', status: 'completed' }), '');
});
