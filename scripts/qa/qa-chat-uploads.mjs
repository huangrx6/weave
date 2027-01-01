// Verify renderer conversion and the bounded main-process Office reader without a
// workspace, a provider or a replacement IPC bridge. All sample bytes live in memory.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Excel from 'exceljs';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

const require = createRequire(import.meta.url);
const { createZipArchive } = require('../../electron/main/domains/extensions/extension-archive.cjs');
const { previewOfficeUpload } = require('../../electron/main/domains/workspace/archive-preview.cjs');
const { validateInput } = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs');
const workbook = new Excel.Workbook();
const sheet = workbook.addWorksheet('数据');
sheet.addRow(['地区', '数量']);
sheet.addRow(['郑州', 42]);
sheet.getCell('AB126').value = '末行';
const excel = previewOfficeUpload({ format: 'xlsx', data: Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64') });
const zip = (format, path, content) => previewOfficeUpload({
  format, data: Buffer.from(createZipArchive([{ path, content }])).toString('base64'),
});
const word = zip('docx', 'word/document.xml',
  '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>工作</w:t></w:r><w:r><w:t>总结</w:t></w:r></w:p></w:document>');
const slides = zip('pptx', 'ppt/slides/slide1.xml', '<sld><p><t>项目进展</t></p></sld>');

await withConversationRenderer('composer-motion', async (page, origin) => {
  await page.setContent('<p>Weave PDF 729</p>');
  const pdf = (await page.pdf()).toString('base64');
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const result = await page.evaluate(async ({ word, excel, slides, pdf }) => {
    const { officeClipboardText } = await import('/web/src/shared/files/ArchivePreview.tsx');
    const { readChatAttachment } = await import('/web/src/features/temporary-chat/chat-attachments.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = 240;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(24);
    const mime = 'video/mp4';
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    const chunks = [];
    recorder.ondataavailable = e => chunks.push(e.data);
    const finished = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < 15; i++) {
      context.fillStyle = 'rgb(' + (i * 16) + ',100,150)';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    recorder.stop();
    await finished;
    for (const track of stream.getTracks()) track.stop();
    const video = await readChatAttachment(new File(chunks, '演示.mp4', { type: mime }));
    const png = await readChatAttachment(new File([await new Promise(resolve => canvas.toBlob(resolve))], '构图.png', { type: 'image/png' }));
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + video.data;
    await image.decode();
    const pixels = document.createElement('canvas');
    pixels.width = image.width;
    pixels.height = image.height;
    const c = pixels.getContext('2d');
    c.drawImage(image, 0, 0);
    const diff = c.getImageData(500, 630, 1, 1).data[0] - c.getImageData(60, 30, 1, 1).data[0];
    const pdfFile = await readChatAttachment(new File([Uint8Array.fromBase64(pdf)], 'sample.pdf', { type: 'application/pdf' }));
    return { word: officeClipboardText(word, true), excel: officeClipboardText(excel, true), slides: officeClipboardText(slides, true),
      pdf: pdfFile.text, png, video, width: image.width, height: image.height, diff };
  }, { word, excel, slides, pdf });
  assert.match(result.excel, /数据[\s\S]*郑州\t42[\s\S]*末行/);
  assert.equal(result.word, '工作总结');
  assert.match(result.slides, /项目进展/);
  assert.match(result.pdf, /Weave PDF 729/);
  assert.equal(result.png.mimeType, 'image/png');
  assert.equal(result.video.name, '视频抽帧 · 演示.mp4');
  assert.equal(result.width, 840);
  assert.equal(result.height, 822);
  assert.ok(result.diff > 40, 'video should sample different frames');
  const textFiles = [{ name: '数据.xlsx', text: result.excel }, { name: '总结.docx', text: result.word }];
  const payload = validateInput({ id: 'mixed', textFiles, images: [result.png, result.video] });
  assert.deepEqual(payload.textFiles, textFiles);
  assert.deepEqual(payload.images.map(image => image.mimeType), ['image/png', 'image/jpeg']);
  console.log('Passed DOCX, XLSX, PPTX, PDF, PNG, MP4 frame sampling and mixed chat input validation.');
});
