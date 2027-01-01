import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export async function pdfText(file: File) {
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: new URL('./pdfjs/cmaps/', window.location.href).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./pdfjs/standard_fonts/', window.location.href).href,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new Error('PDF 超过 300 页，请拆分后添加');
    let text = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!('str' in item)) continue;
        text += item.str + (item.hasEOL ? '\n' : ' ');
        if (text.length > 100_000) throw new Error('PDF 文字超过 10 万字，请拆分后添加');
      }
      text += '\n';
      page.cleanup();
    }
    return text.trim();
  } finally {
    await task.destroy();
  }
}
