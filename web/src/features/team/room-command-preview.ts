/** Presentation hints only. Never use these labels to decide what a command may do. */
export interface RoomCommandPreview {
  kind: 'read' | 'search' | 'inspect';
  prefix: string;
  detail: string;
}

const gitViews: Record<string, string> = {
  status: '工作区状态', diff: '文件差异', log: '提交记录', show: '提交内容',
  'rev-parse': '版本信息', 'ls-files': '跟踪文件', 'ls-tree': '目录树', 'check-ignore': '忽略规则',
};

function fileName(path: string) {
  return path.replace(/\/+$/, '').split('/').pop() || path;
}

function previewPart([tool, ...args]: string[]): RoomCommandPreview | undefined {
  const targets = args.filter(arg => !arg.startsWith('-'));
  if (tool === 'pwd' || tool === 'ls') {
    return { kind: 'inspect', prefix: '查看目录', detail: tool === 'pwd' ? '当前路径' : targets.map(fileName).join('、') || '当前目录' };
  }
  if (tool === 'git') {
    const verb = args[0] === '--no-optional-locks' ? args[1] : args[0];
    if (verb === 'branch' && /^branch (?:-[arv]+|--all)$/.test(args.join(' '))) {
      return { kind: 'inspect', prefix: '检查 Git', detail: '分支列表' };
    }
    if (!Object.hasOwn(gitViews, verb) || args.some(arg => /^--(?:output|ext-diff)/.test(arg))) return;
    return { kind: 'inspect', prefix: '检查 Git', detail: gitViews[verb] };
  }
  if (tool === 'find' && !args.some(arg => /^-(?:delete|exec|ok|fprint|fls)/.test(arg))) {
    const names = args.filter((_, i) => /^-i?name$/.test(args[i - 1]));
    if (names.length) return { kind: 'search', prefix: '查找文件', detail: names.join('、') };
  }
  if (tool === 'rg' || tool === 'grep') {
    if (args.some(arg => /^--(?:pre|hostname-bin)/.test(arg))) return;
    if (args.includes('--files')) return { kind: 'search', prefix: '查找文件', detail: '文件列表' };
    let i = 0;
    while (args[i]?.startsWith('-')) {
      const flag = args[i++];
      if (flag === '--') break;
      if (/^(-[gABCtT]|--(?:glob|context|type|type-not))$/.test(flag)) i++;
    }
    const query = args[i];
    if (!query) return;
    const source = args.slice(i + 1).find(arg => !arg.startsWith('-') && /\.[\w-]+$/.test(arg));
    // A dense regular expression is more useful in the command detail than in the timeline.
    if (source && /[\\[\]^*<>]|.{32}/.test(query)) {
      return { kind: 'search', prefix: '检索文件', detail: fileName(source) };
    }
    return { kind: 'search', prefix: '检索代码', detail: query };
  }
  if (tool === 'sed' && args.length === 3 && args[0] === '-n' && /^\d+(?:,\d+)?p$/.test(args[1])) {
    const lines = args[1].slice(0, -1).replace(',', '–');
    return { kind: 'read', prefix: '读取文件', detail: `${fileName(args[2])} · 第 ${lines} 行` };
  }
  if (tool === 'cat' || tool === 'head' || tool === 'tail' || tool === 'awk') {
    const files = targets.filter(arg => !/^\d+$/.test(arg));
    if (files.length && /\.log(?:\.\d+)?$/i.test(files.at(-1)!)) {
      return { kind: 'read', prefix: '查看日志', detail: fileName(files.at(-1)!) };
    }
    if (files.length && tool !== 'awk') return { kind: 'read', prefix: '读取文件', detail: files.map(fileName).join('、') };
  }
  if (tool === 'ps' || tool === 'lsof') {
    const pid = args[args.indexOf('-p') + 1];
    if (args.includes('-p') && /^\d+$/.test(pid)) {
      return { kind: 'inspect', prefix: tool === 'lsof' && args.includes('cwd') ? '查看进程目录' : '检查进程', detail: 'PID ' + pid };
    }
  }
  if (/^(java|mvn|node|npm|python3?|go)$/.test(tool) && /^(-{1,2}version|-v|version)$/.test(args[0])) {
    return { kind: 'inspect', prefix: '检查版本', detail: tool };
  }
}

/** Read just the visible command, keeping quoted patterns intact. A pipe may
 * limit or format the first program's output. No shell expressions are evaluated. */
export function previewRoomCommand(command: string): RoomCommandPreview | undefined {
  if (!command || command.length > 4096 || command.endsWith('…') || /[\r\n`]|\$\(/.test(command)) return;
  const parts: RoomCommandPreview[] = [];
  let words: string[] = [];
  let pipe = false;
  const tokens = /'([^']*)'|"((?:\\.|[^"\\])*)"|(&&|[;|])|(2>\/dev\/null|2>&1|\\[()]|[^\s'"&;|\\<>]+)|\s+|./g;
  for (const [token, single, double, operator, bare] of command.matchAll(tokens)) {
    if (!token.trim() || bare === '2>/dev/null' || bare === '2>&1') continue;
    if (!operator) {
      const word = single ?? double ?? bare;
      if (word === undefined) return;
      words.push(word);
      continue;
    }
    const separator = words[0] === 'echo' && /^[-=]/.test(words.slice(1).join(' '));
    if (!separator && !(pipe && isOutputFilter(words))) {
      const part = previewPart(words);
      if (!part) return;
      parts.push(part);
    }
    words = [];
    pipe = operator === '|';
  }
  if (!(pipe && isOutputFilter(words))) {
    const last = previewPart(words);
    if (!last) return;
    parts.push(last);
  }
  if (parts.length < 2) return parts[0];
  const first = parts[0];
  const same = parts.every(part => part.prefix === first.prefix);
  const details = parts.map(part => {
    if (!same && part.prefix === '检查 Git') return part.detail === '工作区状态' ? 'Git 状态' : 'Git ' + part.detail;
    if (!same && part.prefix === '查看目录' && part.detail === '当前目录') return '目录内容';
    return part.detail;
  });
  return {
    kind: same ? first.kind : 'inspect',
    prefix: same ? first.prefix : '查看工作区',
    detail: details.join(' · '),
  };
}

function isOutputFilter(words: string[]) {
  return /^(?:(?:head|tail)(?: -n \d+| -\d+)?|cut -c\d+-\d+)$/.test(words.join(' '));
}

/** For a mixed script, show concrete references without labelling the entire script as a read. */
export function commandReferences(command: string): string {
  const files = command.match(/(?:^|[\s'"/])([\w.-]+\.(?:[cm]?[jt]sx?|md|json|ya?ml|xml|toml|ini|java|py|rs|go|log|properties|conf|sql)|README|Dockerfile|\.gitignore)(?=$|[\s'";|&])/gi);
  if (files?.length) return files.slice(0, 3).map(file => file.replace(/^[\s'"/]/, '')).join('、');
  const pid = command.match(/\b(?:ps|lsof)\b[^;|&]*?\s-p\s*(\d+)/);
  if (pid) return 'PID ' + pid[1];
  return '';
}

// The model may supply a short public description alongside the shell command.
// Use only prose here. Keep the original arguments inside the tool inspector.
export function roomCommandPurpose(command: string, description: unknown, preview?: RoomCommandPreview): string {
  if (typeof description === 'string') {
    const text = description.trim();
    if (/^[\p{L}\p{N} ，、。,.!?！？（）()_-]{4,80}$/u.test(text)
      && !text.includes(command) && !command.includes(text)
      && !/^(?:bash|sh|zsh|rg|grep|sed|cat|git|ls|cd|npm|pnpm|node|python\d*)\s/i.test(text)) {
      return text;
    }
  }
  if (preview?.prefix === '检查 Git') {
    if (preview.detail === '工作区状态') return '检查是否有未提交的改动';
    if (preview.detail === '文件差异') return '核对文件改动';
    if (preview.detail === '提交记录') return '查看最近的提交';
  }
  if (preview?.prefix === '检查版本') return '核对运行环境的版本';
  if (preview?.prefix === '检查进程') return '确认进程是否在运行';
  if (preview?.prefix === '查看进程目录') return '定位进程的工作目录';
  if (preview?.prefix === '查看日志') return '查看运行日志';
  if (preview?.kind === 'read') {
    if (/\b(?:README|CONTRIBUTING)\b/i.test(preview.detail)) return '查阅项目说明';
    if (/\b(?:pom\.xml|package\.json|Cargo\.toml|build\.gradle)\b/i.test(preview.detail)) return '核对项目依赖和构建配置';
    if (/\.(?:ya?ml|toml|ini|properties|conf)\b/i.test(preview.detail)) return '核对配置';
  }
  return '';
}
