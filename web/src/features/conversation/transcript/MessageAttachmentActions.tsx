import { useEffect, useId, useMemo, useState } from 'react';
import { DeferredFilePreview } from '../../../shared/files/DeferredFilePreview';
import { ApplicationsMenu, type FileOpenWith } from '../../../shared/files/FilePreviewMenu';
import { previewExtension, previewFormatForFile } from '../../../shared/files/file-preview';
import { resolvePathToken } from '../../../shared/files/file-path-links';
import { desktopPlatform, revealFileLabel } from '../../../shared/lib/desktop-platform';
import { ActionMenu, type MenuAction } from '../../../shared/ui/ActionMenu';
import { SideDrawer } from '../../../shared/ui/SideDrawer';
import { useToast } from '../../../shared/ui/Toast';
import type { FilePreviewResult } from '../../../types/file-preview-types';
import type { PromptFile } from './PromptAttachments';

export type AttachmentMenuPoint = { anchor: HTMLButtonElement; x: number; y: number };
type Target = { source: 'workspace'; path: string; cwd: string } | { source: 'attachment'; path: string; cwd?: never };

function readFile(target: Target) {
  return target.source === 'workspace'
    ? window.piApi.filePreview(target.cwd, target.path)
    : window.piApi.attachmentFile({ path: target.path });
}

function canCopy({ name, mime }: PromptFile) {
  return ['docx', 'xlsx', 'pptx'].includes(previewExtension(name))
    || !['image', 'audio', 'video', 'pdf', 'unsupported'].includes(previewFormatForFile(name, mime));
}

async function copyContents(target: Target) {
  const file = await readFile(target);
  if (file.truncated) throw new Error('文件内容超出预览范围，请用系统应用打开后复制');
  let text = file.kind === 'text' ? file.text : undefined;
  if (file.kind === 'archive' && file.archive && file.archive.format !== 'zip') {
    const { officeClipboardText } = await import('../../../shared/files/ArchivePreview');
    text = officeClipboardText(file.archive);
  }
  if (!text) throw new Error('文件没有可复制的文本');
  await navigator.clipboard.writeText(text);
}

function AttachmentPreview({ name, target, openWith, onClose }: {
  name: string; target: Target; openWith: FileOpenWith; onClose: () => void;
}) {
  const toast = useToast();
  const [file, setFile] = useState<FilePreviewResult | null>(null);
  const { source, path, cwd } = target;
  useEffect(() => {
    let current = true;
    void readFile(target).then(result => {
      if (current) setFile({ ...result, name });
    }, error => {
      if (current) { toast.error(error); onClose(); }
    });
    return () => { current = false; };
  }, [source, path, cwd, name]);
  return <SideDrawer label="附件预览" title={name} itemKey={path} layout="workspace" onClose={onClose}>
    <DeferredFilePreview file={file} loading={!file} openWith={openWith} onOpenExternal={openWith.openDefault} />
  </SideDrawer>;
}

export function MessageAttachmentActions({ file, target, menu, onOpen, onClose }: {
  file: PromptFile; target: Target; menu?: AttachmentMenuPoint; onOpen: () => void; onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [applications, setApplications] = useState<boolean>();
  const openWith = useMemo<FileOpenWith>(() => {
    const open = (appPath?: string) => { void window.piApi.openWith({ ...target, appPath }).catch(toast.error); };
    return {
      openDefault: () => open(),
      reveal: { label: revealFileLabel(), run: () => { void window.piApi.revealFile(target).catch(toast.error); } },
      async loadApplications() {
        const { apps } = await window.piApi.fileActions(target);
        return apps.map(app => ({ id: app.path, label: app.name, iconUrl: app.icon, run: () => open(app.path) }));
      },
    };
  }, [target.source, target.path, target.cwd, toast]);
  if (!menu) return <AttachmentPreview target={target} name={file.name} openWith={openWith} onClose={onClose} />;
  if (applications) return <ApplicationsMenu anchor={menu.anchor} id={id} openWith={openWith}
    onBack={() => setApplications(false)} onClose={onClose} />;
  const items: MenuAction[] = [];
  if (!file.isDirectory) {
    items.push({ label: '打开文件', run: onOpen });
    items.push({ label: '用默认应用打开', run: openWith.openDefault });
    if (desktopPlatform() === 'darwin' && typeof window.piApi.fileActions === 'function') {
      items.push({ label: '打开方式', id: 'open-with', navigation: 'forward', run: () => setApplications(true) });
    }
    items.push({ label: '另存为…', dividerBefore: true, run: () => {
      void window.piApi.saveFileAs({ ...target, name: file.name }).catch(toast.error);
    } });
  }
  items.push({ label: '复制路径', run: () => {
    void navigator.clipboard.writeText(resolvePathToken(target.path, target.cwd))
      .then(() => toast.success('已复制路径'), toast.error);
  } });
  if (!file.isDirectory && canCopy(file)) {
    items.push({ label: '复制文件内容', run: () => {
      void copyContents(target).then(() => toast.success('已复制文件内容'), toast.error);
    } });
  }
  items.push(openWith.reveal);
  const source = file.source === 'workspace' ? file.path : file.name;
  return <ActionMenu {...menu} id={id} label={'文件操作 · ' + file.name} hint={source}
    className="file-actions-menu attachment-actions-menu" items={items}
    initialFocus={applications === false ? 'open-with' : undefined} onClose={onClose} />;
}
