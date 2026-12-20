import type { ReactNode, Ref } from 'react';
import { PanelLeft } from 'lucide-react';
import { HintButton } from '../../shared/ui/HintButton';
export function ShellHeader({ className, onExpandSidebar, expandRef, children }: {
  className: string;
  onExpandSidebar?: () => void;
  expandRef?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}) {
  return <header className={`shell-header ${className}`}>
    {onExpandSidebar && <HintButton ref={expandRef} className="icon-button shell-panel-toggle sidebar-expand"
      aria-label="展开侧边栏" aria-expanded={false} onClick={onExpandSidebar}>
      <PanelLeft aria-hidden="true" />
    </HintButton>}
    {children}
  </header>;
}
