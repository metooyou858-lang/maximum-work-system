import { fork } from 'node:child_process';
import { copyFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const paymentImportLimits = Object.freeze({
  bytes: 10 * 1024 ** 2,
  pages: 8,
  imagePixels: 16_000_000,
  pagePixels: 6_000_000,
  text: 150_000,
  uploadMs: 15_000,
  processMs: 60_000,
});

const errors = {
  empty: [400, 'Выберите непустой файл.'],
  bytes: [413, 'Файл должен быть не больше 10 МиБ.'],
  format: [415, 'Выберите PDF, Word, JPG, PNG или WebP.'],
  invalid: [422, 'Не удалось прочитать этот файл. Проверьте его или выберите другой.'],
  password: [422, 'Снимите пароль с документа и выберите файл снова.'],
  wordImage: [422, 'В Word не найден текст. Сохраните документ в PDF или выберите исходное фото.'],
  pages: [413, 'Выберите PDF размером до 8 страниц.'],
  pixels: [413, 'Фото слишком большое. Уменьшите его и повторите.'],
  content: [413, 'Документ слишком сложный для распознавания. Загрузите только страницу с реквизитами.'],
  uploadTimeout: [408, 'Файл не успел загрузиться. Повторите попытку.'],
  timeout: [504, 'Распознавание заняло слишком много времени. Выберите страницу с реквизитами или введите их вручную.'],
  engine: [503, 'Распознавание временно недоступно. Реквизиты можно ввести вручную.'],
  busy: [429, 'Сейчас распознаётся другой файл. Повторите через несколько секунд.'],
  cancelled: [499, 'Распознавание отменено.'],
};

function failure(code) {
  const [status, message] = Object.hasOwn(errors, code) ? errors[code] : errors.engine;
  return Object.assign(new Error(message), { status });
}

const labels = {
  innKpp: /ИНН[ \t]*[/\\][ \t]*КПП/.source,
  customer_inn: /ИНН|INN/.source,
  customer_kpp: /КПП|KPP/.source,
  customer_bank_bik: /БИК(?:[ \t]+банка)?|BIK/.source,
  customer_bank_account: /расч[её]тн(?:ый|ого)[ \t]+сч[её]та?|расч\.?[ \t]*сч[её]т|р[ \t]*[/.\\][ \t]*с(?:ч[её]т)?/.source,
  customer_correspondent_account: /корреспондентск(?:ий|ого)[ \t]+сч[её]та?|корр\.?[ \t]*сч[её]т|к[ \t]*[/.\\][ \t]*с(?:ч[её]т)?/.source,
  customer_bank_name: /наименование[ \t]+банка|банк[ \t]+получателя|банк(?=[ \t]*[:=\t])|^банк$/.source,
};
const lengths = {
  customer_inn: [10, 12],
  customer_kpp: [9],
  customer_bank_bik: [9],
  customer_bank_account: [20],
  customer_correspondent_account: [20],
};
const labelPattern = new RegExp(
  '(?<![\\p{L}\\d])(?:' + Object.entries(labels).map(([key, pattern]) => '(?<' + key + '>' + pattern + ')').join('|') + ')(?![\\p{L}\\d])',
  'giu',
);
const valueText = text => text.replace(/^[\s:=№#|–—-]+/u, '').trim();

function innKppPairs(text) {
  const separated = [...text.matchAll(/(?<!\d)(\d(?:[ \t-]*\d){9,11})[ \t]*[/\\|][ \t]*(\d(?:[ \t-]*\d){8})(?!\d)/gu)];
  if (separated.length) return separated.map(([, inn, kpp]) => [inn.replace(/\D/gu, ''), kpp.replace(/\D/gu, '')]);
  const words = text.split(/\s+/u);
  const pairs = [];
  for (let index = 0; index + 1 < words.length; index += 2) {
    const [inn, kpp] = words.slice(index, index + 2);
    if (!/^(?:\d{10}|\d{12})$/u.test(inn) || !/^\d{9}$/u.test(kpp)) break;
    pairs.push([inn, kpp]);
  }
  return pairs;
}

function containsTwoParties(text) {
  const cells = text.split(/[\n\t|]+| {2,}/u).map(value => value.trim());
  const suffix = /(?:$|\s*[:=]|\s+(?:ООО|АО|ПАО|ИП|ФГУП|НКО|ГБУ|МБУ)(?!\p{L}))/.source;
  const payer = new RegExp('^(?:заказчик|плательщик|покупатель|банк[ \t]+плательщика)' + suffix, 'iu');
  const recipient = new RegExp('^(?:подрядчик|исполнитель|получатель|поставщик|банк[ \t]+получателя)' + suffix, 'iu');
  return cells.some(cell => payer.test(cell)) && cells.some(cell => recipient.test(cell));
}

function numbers(value, sizes) {
  return value.split(/[/\\|;,]+/u).flatMap(part => {
    const text = valueText(part);
    const tokens = text.match(/^\d+(?:[ \t-]+\d+)*/u)?.[0];
    if (!tokens) return [];
    const digits = tokens.replace(/\D/gu, '');
    if (sizes.includes(digits.length)) return [digits];
    const words = tokens.split(/[ \t-]+/u);
    return words.every(word => sizes.includes(word.length)) ? words : [];
  });
}

export function extractPaymentCandidates(raw) {
  const text = raw.normalize('NFKC').replace(/\u00ad/gu, '').replace(/\r\n?/gu, '\n');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const linesWithLabels = lines.map(line => [...line.matchAll(labelPattern)]);
  const found = new Map();
  const add = (field, values) => {
    if (!values.length) return;
    const candidates = found.get(field) ?? new Set();
    values.forEach(value => candidates.add(value));
    found.set(field, candidates);
  };

  lines.forEach((line, lineIndex) => {
    const matches = linesWithLabels[lineIndex];
    matches.forEach((match, index) => {
      const key = Object.keys(match.groups).find(candidate => match.groups[candidate] !== undefined);
      let value = valueText(line.slice(match.index + match[0].length, matches[index + 1]?.index));
      if (!value && index === matches.length - 1) {
        const next = lines[lineIndex + 1] ?? '';
        value = valueText(next.slice(0, linesWithLabels[lineIndex + 1]?.[0]?.index));
      }
      if (key === 'innKpp') {
        for (const [inn, kpp] of innKppPairs(value)) {
          add('customer_inn', numbers(inn, lengths.customer_inn));
          add('customer_kpp', [kpp]);
        }
      } else if (key === 'customer_bank_name') {
        if (value.length <= 200 && /\p{L}/u.test(value) && !/^(?:плательщика|получателя|филиала)[ \t]*$/iu.test(value)) add(key, [value]);
      } else {
        add(key, numbers(value, lengths[key]));
      }
    });
  });

  const multipleOrganizations = (found.get('customer_inn')?.size ?? 0) > 1 || containsTwoParties(text);
  const values = {};
  const ambiguous = [];
  for (const [key, candidates] of found) {
    if (candidates.size > 1) ambiguous.push(key);
    else if (!multipleOrganizations) [values[key]] = candidates;
  }
  return { values, ambiguous, multipleOrganizations };
}

export function detectPaymentFormat(bytes) {
  if (!bytes.length) throw failure('empty');
  if (bytes.length > paymentImportLimits.bytes) throw failure('bytes');
  const starts = hex => bytes.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  if (starts('d0cf11e0a1b11ae1')) return 'doc';
  if (starts('504b0304')) return 'docx';
  if (starts('89504e470d0a1a0a')) return 'png';
  if (starts('ffd8ff')) return 'jpeg';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  throw failure('format');
}

function readUpload(req, signal) {
  const declared = req.headers['content-length'];
  if (declared !== undefined && Number(declared) > paymentImportLimits.bytes) throw failure('bytes');
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const finish = (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onAbort);
      if (code) {
        req.pause();
        reject(failure(code));
      } else resolve(Buffer.concat(chunks, size));
    };
    const onData = chunk => {
      size += chunk.length;
      if (size > paymentImportLimits.bytes) finish('bytes');
      else chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onAbort = () => finish('cancelled');
    const timer = setTimeout(() => finish('uploadTimeout'), paymentImportLimits.uploadMs);
    timer.unref();
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', onAbort);
    req.on('end', onEnd);
    req.on('data', onData);
  });
}

export async function recognizePaymentFile(bytes, { signal = new AbortController().signal } = {}) {
  const format = detectPaymentFormat(bytes);
  if (signal.aborted) throw failure('cancelled');
  if (format === 'doc' || format === 'docx') return parseInWorker(bytes, format, null, signal);

  // Tesseract needs both installed public language models in one local directory.
  const models = ['rus', 'eng'];
  let folder;
  try {
    folder = await mkdtemp(join(tmpdir(), 'maximum-payment-models-'));
    for (const code of models) {
      const source = dirname(require.resolve('@tesseract.js-data/' + code));
      await copyFile(join(source, '4.0.0_best_int', code + '.traineddata.gz'), join(folder, code + '.traineddata.gz'));
    }
  } catch {
    if (folder) await removeModels(folder, models);
    throw failure('engine');
  }
  try {
    return await parseInWorker(bytes, format, folder, signal);
  } finally {
    await removeModels(folder, models);
  }
}

async function removeModels(folder, models) {
  await Promise.all(models.map(code => rm(join(folder, code + '.traineddata.gz'), { force: true })));
  await rmdir(folder);
}

function parseInWorker(bytes, format, langPath, signal) {
  if (signal.aborted) throw failure('cancelled');
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const child = fork(fileURLToPath(new URL('./object-payment-worker.mjs', import.meta.url)), [], {
    env, execArgv: ['--max-old-space-size=192'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced', windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let result;
    let stopped;
    const stop = code => {
      if (stopped) return;
      stopped = code;
      child.kill('SIGKILL');
    };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), paymentImportLimits.processMs);
    timer.unref();
    child.once('message', message => { result = message; });
    child.once('error', () => stop('engine'));
    child.once('close', exitCode => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (!stopped && exitCode === 0 && result?.values) resolve(result);
      else reject(failure(stopped ?? result?.error ?? 'engine'));
    });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else child.send({ bytes, format, langPath }, error => { if (error) stop('engine'); });
  });
}

export function createPaymentImport() {
  let busy = false;
  return async (req, signal) => {
    if (busy) throw failure('busy');
    busy = true;
    try {
      return await recognizePaymentFile(await readUpload(req, signal), { signal });
    } finally {
      busy = false;
    }
  };
}
