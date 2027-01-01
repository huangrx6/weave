import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { RoleSpace } from '../../types/role-spaces';
import type { TeamBot, TeamSettings } from '../../types/team';

export type TeamPresetsSnapshot = {
  bots: TeamBot[];
  spaces: RoleSpace[];
  settings: TeamSettings;
};

export function useTeamPresets(withSpaces = false) {
  const [data, setData] = useState<TeamPresetsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reloadRequest = useRef(0);
  const reload = useCallback(async (silent = false) => {
    const request = ++reloadRequest.current;
    if (!silent) setLoading(true);
    setError('');
    try {
      const [bots, spaces, settings] = await Promise.all([
        window.piApi.teamBotsList(),
        withSpaces ? window.piApi.teamRoleSpaces?.() ?? [] : [],
        window.piApi.teamSettings(),
      ]);
      if (request !== reloadRequest.current) return;
      setData({
        bots: bots || [],
        spaces,
        settings,
      });
    } catch (cause) {
      if (request === reloadRequest.current) setError(errorText(cause));
    } finally {
      if (request === reloadRequest.current) setLoading(false);
    }
  }, [withSpaces]);

  useEffect(() => {
    void reload(false);
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (!event?.streaming && !event?.reviewProgress) void reload(true);
    });
    return () => { ++reloadRequest.current; off?.(); };
  }, [reload]);

  return { data, loading, error, reload };
}
