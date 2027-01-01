import { lazy, Suspense } from 'react';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { PageLoading } from '../../shared/ui/PageLoading';

const Hosts = lazy(() => import('../remote-hosts/RemoteHostsCanvas').then(module => ({ default: module.RemoteHostsCanvas })));

// Leave the underlying role editor or message draft mounted while repairing a host.
export function RemoteHostSettingsDialog({ onClose }: { onClose: () => void }) {
  return <DetailDialog size="xl" label="远程主机设置" onClose={onClose}>
    {close => {
      const header = <DetailHeader title="远程主机设置" onClose={close} />;
      return <Suspense fallback={<>{header}<PageLoading>正在读取主机设置…</PageLoading></>}>
        <Hosts header={header} />
      </Suspense>;
    }}
  </DetailDialog>;
}
