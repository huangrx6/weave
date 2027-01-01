// Quick feedback while editing. Git still validates the ref and its availability on submit.
export function branchNameProblem(name: string, branches: readonly { name: string; remote?: boolean }[]) {
  if (!name) return '';
  if (name === 'HEAD' || name.length > 1024 || name.startsWith('-') || name.endsWith('.')
    || name.includes('..') || name.includes('@{') || /[\x00-\x20\x7f~^:?*\[\\]/.test(name)
    || name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    return '分支名无效，请检查空格、特殊字符和斜杠位置。';
  }
  if (branches.some(branch => !branch.remote && branch.name === name)) return '本地已有同名分支。';
  return '';
}

export function worktreeFolderProblem(folder: string) {
  if (!folder) return '';
  if (/[<>:"/\\|?*\x00-\x1f]/.test(folder) || folder.endsWith('.')
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(folder)) {
    return '请输入有效的文件夹名。要更改位置，请选择父目录。';
  }
  return '';
}
