import { X } from 'lucide-react';
import { AttachmentFileDetails, type FileDetails } from './AttachmentFileDetails';
import '../styles/composer-attachments.css';

export function ComposerFileAttachment({ file, onRemove, onPreview }: { file: FileDetails; onPreview?: () => void; onRemove: () => void }) {
  const details = <AttachmentFileDetails attachment={file} />;
  return <div className="composer-attachment is-file" title={file.source === 'workspace' ? file.path : file.name}>
    {onPreview ? <button type="button" className="composer-file-preview-trigger"
      aria-label={'查看附件 ' + file.name} onClick={onPreview}>{details}</button> : details}
    <button type="button" className="composer-attachment-remove" aria-label={`移除 ${file.name}`}
      title="移除" onClick={onRemove}><X /></button>
  </div>;
}
