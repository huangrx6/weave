import { useEffect, useState } from 'react';
import { errorText } from '../../../shared/lib/error-text';
import { LoadingState } from '../../../shared/ui/LoadingState';
import { BoardConfirmation } from './BoardDraftEditor';
import type { BoardPreview } from './board-contract';
import type { BoardSession } from './board-session';

type Props = {
  session: BoardSession;
  requestId: string;
  onClose: () => void;
  onResumed?: (requestId: string) => void;
};

export function ResumeConfirmation({ session, requestId, onClose, onResumed }: Props) {
  const [result, setResult] = useState<BoardPreview>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    session.previewResume(requestId).then(value => { if (live) setResult(value); })
      .catch(cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [session, requestId]);
  if (!result) return <div className="ws-request-state">
    {error ? <span role="alert">{error}</span> : <LoadingState>正在核对续写内容</LoadingState>}
    <button type="button" className="text-button" onClick={onClose}>取消</button>
  </div>;
  return <BoardConfirmation preview={result} onClose={onClose} onSubmit={async (preview, keep) => {
    const id = await session.resume(requestId, preview, keep);
    onResumed?.(id);
  }} />;
}
