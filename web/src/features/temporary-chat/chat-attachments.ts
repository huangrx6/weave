import type { TemporaryImage } from './temporary-chat-store.ts';

function base64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reader.onabort = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

async function documentText(file: File, extension: string) {
  if (extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    if (file.size > 16_000_000) throw new Error('Office 文档不能超过 16 MB');
    if (!window.piApi?.officeUploadPreview) throw new Error('请完整退出并重启 Weave 以启用文档导入');
    const data = await base64(file);
    const office = await window.piApi.officeUploadPreview({ format: extension, data })
      .catch(() => { throw new Error('无法解析文档，请检查格式、大小或加密状态'); });
    const { officeClipboardText } = await import('../../shared/files/ArchivePreview');
    return officeClipboardText(office, true);
  }
  if (extension === 'pdf' || file.type === 'application/pdf') {
    if (file.size > 20_000_000) throw new Error('PDF 不能超过 20 MB');
    const { pdfText } = await import('./chat-pdf');
    return pdfText(file);
  }
  if (['doc', 'ppt', 'xls'].includes(extension)) throw new Error('请先另存为 ' + extension.toUpperCase() + 'X');
  if (file.size > 400_003) throw new Error('仅能读取文本、Office、PDF、图片和可解码视频，文本合计最多 10 万字');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (!text.includes('\0')) return text;
  } catch { /* Binary data cannot be passed as text. */ }
  throw new Error('无法读取此格式，请换用 UTF-8 文本、Office、PDF、图片或可解码视频');
}

// Sample locally. Only the labelled contact sheet is an image input, never the binary or audio.
async function videoSheet(file: File) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  const wait = (event: 'loadeddata' | 'seeked', start: () => void) => new Promise<void>((resolve, reject) => {
    const controller = new AbortController();
    const timer = window.setTimeout(fail, 12000);
    function done() {
      clearTimeout(timer);
      controller.abort();
    }
    function fail() {
      done();
      reject(new Error('视频解码失败或超时，请尝试 H.264 MP4'));
    }
    video.addEventListener(event, () => { done(); resolve(); }, { signal: controller.signal });
    video.addEventListener('error', fail, { signal: controller.signal });
    try { start(); } catch { fail(); }
  });
  try {
    await wait('loadeddata', () => { video.src = url; });
    const { duration, videoWidth, videoHeight } = video;
    if (!Number.isFinite(duration) || !duration || !videoWidth || !videoHeight) throw new Error('没有可读取的视频画面');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('无法提取视频画面');
    const scale = Math.min(1, 800 / Math.max(videoWidth, videoHeight));
    const w = Math.max(1, Math.round(videoWidth * scale)), h = Math.max(1, Math.round(videoHeight * scale));
    const columns = w >= h ? 2 : 3;
    canvas.width = columns * w;
    canvas.height = (h + 34) * (6 / columns);
    const style = getComputedStyle(document.documentElement);
    ctx.fillStyle = style.getPropertyValue('--paper-white');
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = style.getPropertyValue('--qr-ink');
    ctx.font = '18px sans-serif';
    for (let i = 0; i < 6; i++) {
      const time = duration * (i + .5) / 6;
      await wait('seeked', () => { video.currentTime = time; });
      const x = (i % columns) * w, y = Math.floor(i / columns) * (h + 34);
      ctx.drawImage(video, x, y, w, h);
      ctx.fillText('Frame ' + (i + 1) + ' / 6    ' + time.toFixed(1) + 's / ' + duration.toFixed(1) + 's    (no audio)', x + 8, y + h + 24, w - 10);
    }
    return canvas.toDataURL('image/jpeg', .9).split(',')[1];
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

function isVideoUpload(file: File) {
  return file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|ogv|mkv)$/i.test(file.name);
}

export async function readChatAttachment(file: File): Promise<TemporaryImage | { name: string; text: string }> {
  const name = file.name;
  if (!name.trim() || name.length > 255 || /[\\/\p{Cc}]/u.test(name)) throw new Error('文件名无效，请重命名');
  if (!file.size) throw new Error('文件为空');
  if (isVideoUpload(file)) {
    const data = await videoSheet(file);
    return { id: crypto.randomUUID(), name: '视频抽帧 · ' + name, mimeType: 'image/jpeg', data };
  }
  const extension = name.split('.').pop()!.toLowerCase();
  const mimeType = file.type || ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif' } as Record<string, string>)[extension] || '';
  if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
    if (file.size > 10 * 1024 * 1024) throw new Error('单张图片不能超过 10 MB');
    return { id: crypto.randomUUID(), name, mimeType, data: await base64(file) };
  }
  if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') throw new Error('请转换为 PNG、JPEG、WebP 或 GIF 图片');
  const text = await documentText(file, extension);
  if (!text.trim()) throw new Error('未提取到文字，请将扫描件转成图片或先做文字识别');
  return { name, text };
}
