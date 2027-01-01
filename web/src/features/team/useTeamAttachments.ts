import { useLayoutEffect, useRef, useState } from 'react';
import { useToast } from '../../shared/ui/Toast';
import type { ComposerAttachment } from '../../types/chat-types';
import type { ThreadFileRef } from '../../types/team';

// These limits match team-thread-images, team-turn-context and the upload IPC.
const MAX_IMAGES = 6;
const MAX_FILES = 16;
const MAX_BYTES = 20_000_000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
type DraftImage = { id: string; src: string; alt: string };
export type TeamAttachmentDraft = { images: DraftImage[]; files: ThreadFileRef[] };

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error(`无法读取「${file.name}」`));
    reader.readAsDataURL(file);
  });
}

export function useTeamAttachments(scope: string, draft?: TeamAttachmentDraft) {
  const toast = useToast();
  const [files, setFiles] = useState<ThreadFileRef[]>(() => draft?.files ?? []);
  const [images, setImages] = useState<DraftImage[]>(() => draft?.images ?? []);
  const [importing, setImporting] = useState(false);
  const request = useRef<symbol>();

  // A delayed picker or upload must not land in the next thread's composer.
  useLayoutEffect(() => {
    setFiles(draft?.files ?? []);
    setImages(draft?.images ?? []);
    setImporting(false);
    return () => { request.current = undefined; };
  }, [scope, draft]);

  // Only the project landing page opts into in-memory drafts. Flush the
  // outgoing contents before restoring a different draft or unmounting.
  useLayoutEffect(() => {
    if (!draft) return;
    return () => { draft.files = files; draft.images = images; };
  }, [draft, files, images]);

  async function add(input?: File[]) {
    if (request.current) return toast.warning('正在添加附件，请稍后再试');
    const token = Symbol();
    request.current = token;
    setImporting(true);
    try {
      const batch: (File | ComposerAttachment)[] = input ?? (await window.piApi.pickAttachments({})).attachments;
      const uploads: ThreadFileRef[] = [];
      const pictures: DraftImage[] = [];
      let exceeded = false;
      for (const file of batch) {
        if (request.current !== token) return;
        try {
          const mime = file instanceof File ? file.type : file.mime;
          const size = file instanceof File ? file.size : file.bytes;
          const image = file instanceof File ? mime.startsWith('image/') : file.kind === 'image';
          if (image ? images.length + pictures.length >= MAX_IMAGES : files.length + uploads.length >= MAX_FILES) {
            exceeded = true;
            continue;
          }
          if (image) {
            if (size > 6 * 1024 * 1024 || !IMAGE_TYPES.has(mime)) throw new Error('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片');
            const data = file instanceof File ? await readBase64(file) : file.data;
            if (!data) throw new Error('读取图片失败');
            pictures.push({ id: crypto.randomUUID(), src: `data:${mime};base64,${data}`, alt: file.name.replace(/\.[^.]+$/, '') || '图片' });
          } else {
            if (!size || size > MAX_BYTES) throw new Error(`「${file.name}」为空或超过 20 MB`);
            const saved = file instanceof File
              ? await window.piApi.saveUpload({ name: file.name, mime, data: await readBase64(file) })
              : file;
            if (!saved.path) throw new Error(`无法添加「${file.name}」`);
            uploads.push({ kind: 'attachment', name: saved.name, path: saved.path, bytes: saved.bytes, marker: saved.marker });
          }
        } catch (error) {
          if (request.current === token) toast.error(error);
        }
      }
      if (request.current !== token) return;
      if (exceeded) toast.warning(`每条消息最多添加 ${MAX_IMAGES} 张图片、${MAX_FILES} 个文件`);
      if (pictures.length) setImages(previous => [...previous, ...pictures]);
      if (uploads.length) setFiles(previous => [...previous, ...uploads]);
    } catch (error) {
      if (request.current === token) toast.error(error);
    } finally {
      if (request.current === token) {
        request.current = undefined;
        setImporting(false);
      }
    }
  }

  return { images, files, setImages, setFiles, importing, add };
}
