import { formatFileSize } from '../../../shared/files/filesize';
import { FileKindIcon, FolderKindIcon } from '../../../shared/files/FileKindIcon';
import { fileIconId } from '../../../shared/files/file-icon';
import { FileName } from '../../../shared/files/PathLabel';
import type { ChatAttachment } from '../../../types/chat-types';
import '../styles/attachment-thumbnail.css';

export type FileDetails = Pick<ChatAttachment, 'name' | 'mime' | 'path'> & {
  cwd?: string;
  bytes?: number;
  lines?: number;
  isDirectory?: boolean;
  source?: 'workspace' | 'attachment';
};

// Draw the format itself at small sizes. Source and folder icons keep the
// project browser's mappings, including framework and language identities.
function formatMark(kind: string) {
  switch (kind) {
    case 'pdf':
      return <path fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round"
        d="M3.8 17.5C1 16.6 5.9 12.1 11.1 11c3.2-.7 6.9-.6 6.6 1.3-.4 2.6-5.5-1-7.7-5.2C8.8 4.8 8.8 2 10.3 2.2c2.4.3-.1 6.8-1.9 10.1-1 1.8-3.1 5.7-4.6 5.2Z" />;
    case 'word':
      return <path d="M1 4h3.1l2 8.7L8.5 4h3l2.4 8.7 2-8.7H19l-3.5 12h-3.1L10 7.7 7.6 16H4.5Z" />;
    case 'table':
      return <path d="M3.6 3.5h3.6L10 8l2.8-4.5h3.6L11.9 10l4.7 6.5h-3.7L10 12l-2.9 4.5H3.4L8.1 10Z" />;
    case 'powerpoint':
      return <path fillRule="evenodd" d="M5.4 3.5h5.2c6.8 0 6.8 8.9 0 8.9H8.3v4.1H5.4Zm2.9 2.4V10h2.1c3 0 3-4.1 0-4.1Z" />;
  }
}

export function AttachmentFileDetails({ attachment }: { attachment: FileDetails }) {
  const { name, mime, isDirectory, bytes, lines } = attachment;
  const kind = isDirectory ? 'folder' : fileIconId(name, mime);
  const mark = formatMark(kind);
  // Retain dotfiles and dotted directory names. Put the extension on the
  // metadata line so an ellipsis never hides the format or splits a name.
  const extension = !isDirectory && name.match(/^(.+)\.([a-zA-Z0-9]{1,10})$/);
  const title = extension ? extension[1] : name;
  // The format already has its own line. Reserve a small suffix for version
  // numbers or dates so similarly named reports remain distinguishable.
  const split = title.match(/^(.{4,}?)([a-zA-Z0-9]{4}|\d{1,3} ?\p{L}|[\p{L}\p{N}]{2})$/u);
  const type = isDirectory ? '文件夹' : extension ? extension[2].toUpperCase() : '文件';
  const size = !isDirectory && typeof bytes === 'number' && bytes >= 0 ? formatFileSize(bytes)
    : lines && lines > 0 ? `${lines.toLocaleString('zh-CN')} 行` : '';
  return <span className="attachment-thumbnail">
    <span className="attachment-format" data-file-icon={kind} aria-hidden="true">
      {mark ? <svg viewBox="0 0 28 32" fill="currentColor" strokeLinejoin="round">
        <path d="M6 1.5H17L25 9.5V27a3.5 3.5 0 0 1-3.5 3.5h-15A3.5 3.5 0 0 1 3 27V5A3.5 3.5 0 0 1 6.5 1.5Z"
          fillOpacity=".1" stroke="currentColor" strokeOpacity=".52" strokeWidth="1.3" />
        <path d="M17 1.5V7a2.5 2.5 0 0 0 2.5 2.5H25Z" fillOpacity=".58" />
        <g transform="translate(5 10) scale(.9)">{mark}</g>
      </svg> : isDirectory ? <FolderKindIcon path={name} expanded={false} /> : <FileKindIcon path={name} mime={mime} />}
    </span>
    <span className="attachment-file-info">
      {split ? <span className="studio-filename attachment-stem"><span>{split[1]}</span><span>{split[2]}</span></span>
        : <FileName name={title} />}
      <span className="attachment-file-meta">{size ? `${type} · ${size}` : type}</span>
    </span>
  </span>;
}
