import type { TeamPlanNode, TeamThread } from '../../types/team';

export function remoteTaskOptions(members: TeamThread[]) {
  return members.flatMap(member => {
    const remote = member.remote;
    if (!remote) return [];
    const { target, issue, pending } = remote;
    return [{
      value: 'bot:' + member.botPresetId, label: member.title,
      description: issue || (pending ? '请先核实原派发' : target.hostName + ' · ' + target.workdir),
      disabled: !!issue || !!pending,
    }];
  });
}

export function selectTextTask(member?: TeamThread): Partial<TeamPlanNode> {
  const target = member?.remote?.target;
  return {
    remoteText: { memberId: member?.id || '', version: target?.version || '', hostName: target?.hostName || '', workdir: target?.workdir || '' },
    model: '', engineId: target?.engineId || '', botPresetId: member?.botPresetId || '', assigneeName: '',
    isolation: undefined, writePaths: undefined,
  };
}

export function textTaskConsent(node: TeamPlanNode, members: TeamThread[]) {
  const bound = node.remoteText;
  const member = members.find(m => m.id === bound?.memberId && m.botPresetId === node.botPresetId);
  const remote = member?.remote;
  if (!bound || !member || !remote || remote.issue || remote.pending || remote.target.version !== bound.version) return;
  const title = node.title.trim();
  const description = node.description?.trim();
  const criteria = node.acceptanceCriteria?.trim();
  const text = [title, description !== title && description, criteria && '验收条件\n' + criteria,
    '请用文字交接结论，文件留在远程主机。'].filter(Boolean).join('\n\n');
  const { hostName, workdir, engineId, model, instructions, version } = remote.target;
  return {
    consent: { key: node.key, memberId: member.id, version, text },
    preview: [member.title + ' · ' + hostName, workdir, engineId + ' · ' + (model || '远端默认模型'),
      text, '随附 Bot 指令\n' + (instructions || '无')].join('\n\n'),
  };
}
