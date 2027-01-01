import { DictationSignal } from './DictationWave';
import { useEffect } from 'react';
import { Check, Mic, Sparkles, X } from 'lucide-react';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { type DictationContextValue, useDictation } from './DictationProvider';
import './styles/inline-dictation.css';

function formatElapsed(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function InlineDictationBar({
  hasExistingText = false,
}: {
  hasExistingText?: boolean;
}) {
  const dictation = useDictation();

  const claim = dictation?.claimInlineHost;
  useEffect(() => claim?.(), [claim]);

  return dictation ? <InlineDictationContent dictation={dictation} hasExistingText={hasExistingText} /> : null;
}

export function InlineDictationContent({ dictation, hasExistingText }: {
  dictation: Pick<DictationContextValue, 'phase' | 'realtime' | 'preview' | 'levels' | 'shortcutLabel'
    | 'elapsedMs' | 'stopAndCommit' | 'skipAiCleanup' | 'cancelDictation'>;
  hasExistingText: boolean;
}) {
  const {
    phase,
    realtime,
    preview,
    shortcutLabel,
    elapsedMs,
    stopAndCommit,
    skipAiCleanup,
    cancelDictation,
  } = dictation;

  const isListening = phase === 'arming' || phase === 'listening_hold' || phase === 'listening_toggle';
  const isCleaning = phase === 'cleaning';

  const statusTitle = phase === 'arming'
    ? '正在连接麦克风'
    : isListening && realtime
      ? '实时听写'
      : isListening
        ? (phase === 'listening_hold' ? '按住说话' : '正在聆听')
        : isCleaning
          ? 'AI 正在整理表达'
          : preview ? '正在确认文字' : '正在转写语音';

  const subHint = isListening
    ? (hasExistingText ? '将追加到当前内容' : (phase === 'listening_hold' ? '松开结束' : 'Enter 完成 · Esc 取消'))
    : '完成后自动填入输入框';

  return (
    <div
      className={`inline-dictation-bar ${isListening ? 'is-listening' : 'is-processing'}`}
      role="status"
      aria-live="polite"
    >
      <div className="inline-dictation-lead">
        <span className="inline-dictation-orb" aria-hidden="true">
          {isListening ? (
            <Mic size={15} />
          ) : isCleaning ? (
            <Sparkles size={14} />
          ) : (
            <LoadingIndicator />
          )}
        </span>
        <div className="inline-dictation-meta">
          <div className="inline-dictation-title-row">
            <strong className="inline-dictation-title">{statusTitle}</strong>
            {isListening && (
              <span className="inline-dictation-timer">{formatElapsed(elapsedMs)}</span>
            )}
          </div>
          <span className="inline-dictation-sub">{subHint}</span>
        </div>
      </div>

      <DictationSignal levels={dictation.levels} processing={!isListening} preview={preview} />

      <div className="inline-dictation-actions">
        {isListening ? (
          phase === 'listening_hold' ? (
            <span className="inline-dictation-hold-pill">松开结束</span>
          ) : (
            <>
              <button
                type="button"
                className="inline-dictation-cancel"
                onMouseDown={(event) => event.preventDefault()}
                onClick={cancelDictation}
                title="取消录音（Esc）"
                aria-label="取消录音"
              >
                <X size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="inline-dictation-commit"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => stopAndCommit()}
                title={`完成录音并转写（${shortcutLabel} 或 Enter）`}
              >
                <Check size={14} aria-hidden="true" />
                <span className="sr-only">完成</span>
              </button>
            </>
          )
        ) : isCleaning ? (
          <button
            type="button"
            className="inline-dictation-ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={skipAiCleanup}
          >
            直接用原文
          </button>
        ) : null}
      </div>
    </div>
  );
}
