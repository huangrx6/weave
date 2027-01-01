import { useState } from 'react';
import { AttachmentFileDetails, type FileDetails } from '../composer/AttachmentFileDetails';
import { formatFileSize } from '../../../shared/files/filesize';
import { useToast } from '../../../shared/ui/Toast';
import { ConversationImageGallery, type ConversationImage } from './ConversationImageGallery';
import { MessageAttachmentActions, type AttachmentMenuPoint } from './MessageAttachmentActions';

export type PromptFile = FileDetails & {
  onOpen?: () => void;
  onPreviewIntent?: () => void;
};

function PromptFileLink({ file }: { file: PromptFile }) {
  const toast = useToast();
  const [menu, setMenu] = useState<AttachmentMenuPoint>();
  const [preview, setPreview] = useState(false);
  const { bytes, lines, name } = file;
  const metadata = [
    typeof bytes === 'number' && bytes >= 0 && formatFileSize(bytes),
    lines && lines > 0 && `${lines.toLocaleString('zh-CN')} 行`,
  ].filter(Boolean).join(' · ');
  const title = [file.source === 'workspace' ? file.path : name, metadata].filter(Boolean).join('\n');
  const details = <AttachmentFileDetails attachment={file} />;
  const target = file.source === 'workspace'
    ? file.cwd && { source: file.source, path: file.path, cwd: file.cwd }
    : { source: 'attachment' as const, path: file.path };
  if (!target || !file.path || typeof window === 'undefined' || !window.piApi) {
    return <span className="attachment-card" title={title}>{details}</span>;
  }
  const label = file.isDirectory ? '显示文件夹' : file.source === 'workspace' ? '打开项目文件' : '打开附件';
  const open = file.onOpen ?? (() => setPreview(true));
  const activate = () => {
    setMenu(undefined);
    if (file.isDirectory) void window.piApi.revealFile(target).catch(toast.error);
    else if (file.onOpen || !window.piApi.openWith) open();
    else void window.piApi.openWith(target).catch(toast.error);
  };
  return <>
    <button type="button" className="attachment-card" title={title} aria-description={metadata || undefined}
      aria-label={label + ' ' + name} onPointerEnter={file.onPreviewIntent} onFocus={file.onPreviewIntent}
      aria-haspopup="menu" aria-expanded={!!menu} aria-keyshortcuts="Shift+F10" onClick={activate}
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ anchor: event.currentTarget, x: event.clientX, y: event.clientY });
      }}
      onKeyDown={event => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
        event.preventDefault();
        event.stopPropagation();
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMenu({ anchor: event.currentTarget, x: left, y: bottom });
      }}>{details}</button>
    {(menu || preview) && <MessageAttachmentActions file={file} target={target} menu={menu} onOpen={open}
      onClose={() => { setMenu(undefined); setPreview(false); }} />}
  </>;
}

/** The caller owns access and image resolution. Only the text below can fold. */
export function PromptAttachments({ images, files }: { images: ConversationImage[]; files?: PromptFile[] }) {
  if (!images.length && !files?.length) return null;
  return <div className={files?.length ? 'user-attachments has-files' : 'user-attachments'} role="group" aria-label="消息附件">
    <ConversationImageGallery images={images} inPrompt />
    {files?.map(file => <PromptFileLink key={JSON.stringify([file.source, file.cwd, file.path])} file={file} />)}
  </div>;
}
