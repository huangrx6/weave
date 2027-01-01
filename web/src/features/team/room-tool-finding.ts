import type { RoomToolCallItem } from './room-trace-text.ts';

// A stored result may only contain the tail of stdout. Never quote arbitrary
// lines, derive a result from the arguments, or imply success from silence.
export function roomToolFinding(tool: RoomToolCallItem, command?: string): string {
  const output = typeof tool.output === 'string' ? tool.output.trim() : '';
  if (!output || (tool.status !== 'completed' && tool.status !== 'failed')) return '';
  const name = tool.name.toLowerCase();
  const shell = /^(bash|shell|command_execution|run_command|powershell)$/.test(name);
  const raw = command ?? (shell ? tool.arguments?.command : '');
  const cmd = typeof raw === 'string' ? raw.trim() : '';

  if (/^(?:node\s+--test|(?:pnpm|npm|yarn)\s+(?:run\s+)?test)(?:\s+[^;&|\r\n]*)?$/.test(cmd)) {
    const summaries = [...output.matchAll(/^(?:#|ℹ) +pass (\d{1,8})\r?\n(?:#|ℹ) +fail (\d{1,8})$/gm)];
    if (summaries.length === 1) {
      const [, passed, failed] = summaries[0];
      return passed + ' 项测试通过' + (failed === '0' ? '' : '，' + failed + ' 项失败');
    }
  }
  if (tool.status === 'failed') {
    if (/\b(?:ENOENT|no such file or directory)\b/i.test(output)) return '找不到文件或目录';
    if (/\b(?:EACCES|EPERM|permission denied|operation not permitted)\b/i.test(output)) return '权限不足';
    if (/\bcommand not found\b/i.test(output)) return '找不到命令';
    if (/\b(?:ECONNREFUSED|connection refused)\b/i.test(output)) return '连接被拒绝';
    if (/\b(?:EADDRINUSE|address already in use)\b/i.test(output)) return '地址已被占用';
    if (/\b(?:ETIMEDOUT|timed out)\b/i.test(output)) return '操作超时';
    if (/^ModuleNotFoundError: No module named /m.test(output)) return '缺少 Python 模块';
    return '';
  }

  if (name === 'ls' && output === '(empty)') return '目录为空';
  if (name === 'find' && output === 'No matching files.') return '未找到匹配的文件';
  if (name === 'grep' && output === 'No matches.') return '未找到匹配的内容';

  if (/^git\s+(?:--no-optional-locks\s+)?status\b[^;&|\r\n]*$/.test(cmd)) {
    if (/^nothing to commit, working tree clean$/m.test(output)) return '工作区干净';
    if (/(?:--short|--porcelain|-s[b]*)\b/.test(cmd) && /^(?:[MADRCUT][ MADRCUT]?| [MADRCUT]|\?\?) \S/m.test(output)) {
      return '工作区有未提交的改动';
    }
  }
  if (/^lsof\b[^;&|\r\n]*$/.test(cmd)) {
    const port = output.match(/\bTCP \S+:(\d{1,5}) \(LISTEN\)$/m)?.[1];
    if (port && Number(port) > 0 && Number(port) <= 65535) return '端口 ' + port + ' 有进程监听';
  }
  if (/^(?:java|mvn) /.test(cmd) && cmd.split(/;|&&/).every(part =>
    /^(?:(?:java|mvn) +(?:--?version|-v)(?: +2>&1)?|echo +[-=]+)$/.test(part.trim()))) {
    const java = output.match(/^(?:openjdk (?:version ")?|java version "|Java version: )(\d+(?:\.\d+){0,3})(?=[", ])/m)?.[1];
    const maven = output.match(/^Apache Maven (\d+\.\d+\.\d+)(?=\s|$)/m)?.[1];
    return [java && 'Java ' + java, maven && 'Maven ' + maven].filter(Boolean).join('，');
  }
  return '';
}
