export type ProfileScope = 'global' | 'temporary' | 'room' | 'workspace';
export type ProfileBindingScope = ProfileScope | 'inherit';

export type ProfileSnapshot = {
  profiles: readonly { id: string; name: string }[];
  workspaceProfileId: string;
  temporaryProfileId: string;
  roomProfileId: string;
} & ({ mainProfileId: string; activeMainProfileId: string } | { globalProfileId: string; activeProfileId: string });

export type ProfileProject = { label: '当前项目' | '当前工作树'; name: string; cwd: string };

// The direct binding can intentionally match the default. Only an empty ID follows future changes.
export function profileBindings(snapshot: ProfileSnapshot) {
  return {
    global: 'mainProfileId' in snapshot ? snapshot.mainProfileId : snapshot.globalProfileId,
    temporary: snapshot.temporaryProfileId,
    room: snapshot.roomProfileId,
    workspace: snapshot.workspaceProfileId,
  };
}

export function profileBindingLabel(snapshot: ProfileSnapshot, id: string) {
  const bindings = profileBindings(snapshot);
  return [
    bindings.global === id && '项目默认',
    bindings.temporary === id && '聊天默认',
    bindings.room === id && '房间默认',
  ].filter(Boolean).join(' · ');
}

export function profileBindingNotice(scope: ProfileBindingScope, project: ProfileProject | null) {
  switch (scope) {
    case 'global': return '已更新项目空间的默认方案。';
    case 'temporary': return '已更新聊天空间的默认方案。';
    case 'room': return '已更新房间的默认方案。';
    case 'inherit': return (project?.label ?? '当前项目') + '已改用项目空间的默认方案。';
    case 'workspace': return '已应用到' + (project?.label ?? '当前项目') + '。';
  }
}
