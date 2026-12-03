import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import Tesseract from 'tesseract.js';
import WordExtractor from 'word-extractor';
import yauzl from 'yauzl';
import { extractPaymentCandidates, paymentImportLimits } from './object-payment-import.mjs';

const require = createRequire(import.meta.url);
const pdfDirectory = dirname(require.resolve('pdfjs-dist/package.json'));
const asset = name => join(pdfDirectory, name).replaceAll('\\', '/') + '/';
const fail = reason => Object.assign(new Error(reason), { reason });

function checkDocx(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error) return reject(fail('invalid'));
      let size = 0;
      let document = false;
      const rejectFile = reason => { zip.close(); reject(fail(reason)); };
      if (zip.entryCount > 600) return rejectFile('content');
      zip.on('error', () => rejectFile('invalid'));
      zip.on('entry', entry => {
        if (entry.generalPurposeBitFlag & 1) return rejectFile('password');
        size += entry.uncompressedSize;
        if (size > 40 * 1024 ** 2 || entry.uncompressedSize > 12 * 1024 ** 2) return rejectFile('content');
        if (entry.fileName === 'word/document.xml') document = true;
        zip.readEntry();
      });
      zip.on('end', () => document ? resolve() : rejectFile('format'));
      zip.readEntry();
    });
  });
}

function bounded(text) {
  if (text.length > paymentImportLimits.text) throw fail('content');
  return text;
}

function textFromPdfItems(items) {
  const rows = [];
  const placed = items.filter(item => 'str' in item && item.str.trim()).sort((a, b) => b.transform[5] - a.transform[5]);
  for (const item of placed) {
    const y = item.transform[5];
    const previous = rows.at(-1);
    if (previous && Math.abs(previous.y - y) < 2) previous.items.push(item);
    else rows.push({ y, items: [item] });
  }
  return rows.map(row => {
    let text = '';
    let right = null;
    for (const item of row.items.sort((a, b) => a.transform[4] - b.transform[4])) {
      const x = item.transform[4];
      if (right !== null) text += x - right > 12 ? '\t' : ' ';
      text += item.str;
      right = x + item.width;
    }
    return text;
  }).join('\n');
}

async function readPdf(bytes, ocr) {
  const loading = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: asset('cmaps'),
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'),
    iccUrl: asset('iccs'),
    useWorkerFetch: false,
    useSystemFonts: false,
    isEvalSupported: false,
    maxImageSize: paymentImportLimits.imagePixels,
    verbosity: 0,
  });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > paymentImportLimits.pages) throw fail('pages');
    let text = '';
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        let pageText = bounded(textFromPdfItems(content.items));
        const candidates = extractPaymentCandidates(pageText);
        if (!Object.keys(candidates.values).length && !candidates.ambiguous.length && !candidates.multipleOrganizations) {
          const size = page.getViewport({ scale: 1 });
          const scale = Math.min(3, Math.sqrt(paymentImportLimits.pagePixels / (size.width * size.height)));
          const viewport = page.getViewport({ scale });
          const canvas = createCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(viewport.height)));
          try {
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            const scanned = await ocr(canvas.toBuffer('image/png'));
            if (scanned) pageText = scanned;
          } finally {
            canvas.width = 1;
            canvas.height = 1;
          }
        }
        text = bounded(text + '\n' + pageText);
      } finally {
        page.cleanup();
      }
    }
    return text;
  } finally {
    await loading.destroy();
  }
}

async function readWord(bytes, format) {
  if (format === 'docx') await checkDocx(bytes);
  const document = await new WordExtractor().extract(bytes);
  const text = bounded(document.getBody({ filterUnicode: false }));
  if (!text.trim()) throw fail('wordImage');
  return text;
}

async function readPhoto(bytes, ocr) {
  const image = sharp(bytes, { limitInputPixels: paymentImportLimits.imagePixels, failOn: 'error' });
  const metadata = await image.metadata();
  if (metadata.width * metadata.height > paymentImportLimits.imagePixels) throw fail('pixels');
  if ((metadata.pages ?? 1) !== 1) throw fail('format');
  const png = await image.autoOrient().resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).png().toBuffer();
  return ocr(png);
}

async function extract(bytes, format, langPath) {
  let worker;
  let usedOcr = false;
  const ocr = async png => {
    usedOcr = true;
    try {
      if (!worker) {
        if (!langPath) throw fail('engine');
        worker = await Tesseract.createWorker('rus+eng', 1, { langPath, cacheMethod: 'none' });
        await worker.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '220' });
      }
      const { data } = await worker.recognize(png, { rotateAuto: true });
      return bounded(data.confidence >= 35 ? data.text : '');
    } catch (error) {
      throw error.reason ? error : fail('engine');
    }
  };
  try {
    let text;
    if (format === 'pdf') text = await readPdf(bytes, ocr);
    else if (format === 'doc' || format === 'docx') text = await readWord(bytes, format);
    else text = await readPhoto(bytes, ocr);
    return { ...extractPaymentCandidates(text), usedOcr };
  } finally {
    if (worker) await worker.terminate();
  }
}

process.once('message', async ({ bytes, format, langPath }) => {
  let result;
  try {
    result = await extract(bytes, format, langPath);
  } catch (error) {
    let reason = error.reason;
    if (!reason && (error.name === 'PasswordException' || /password|encrypt/i.test(error.message))) reason = 'password';
    if (!reason && /pixel limit/i.test(error.message)) reason = 'pixels';
    result = { error: reason ?? 'invalid' };
  }
  process.send(result, () => process.disconnect());
});
