import { PageRegion } from '../../shared/ui/PageLoading';
import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import type { SessionWorkbench } from '../../shell/right-panel/useAppWorkbench';
import { TemporaryChat } from './TemporaryChat';

export function TemporaryChatCanvas({ id, layout, stepDisplay, stepCollapse }: {
  layout: SessionWorkbench;
  id: string;
  stepDisplay?: StepDisplay;
  stepCollapse?: StepCollapse;
}) {
  return <main className="main shell-canvas temporary-main-canvas" aria-label="聊天空间">
    <PageRegion>
      <TemporaryChat
        key={id}
        id={id}
        savedScroll={layout.layout.chatScroll}
        layoutReady={layout.ready}
        stepDisplay={stepDisplay}
        stepCollapse={stepCollapse}
        onScrollPosition={top => layout.scroll('chat', top)}
      />
    </PageRegion>
  </main>;
}
