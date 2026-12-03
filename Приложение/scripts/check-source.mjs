import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = join(root, '..');
const sourceRoots = ['src', 'public/manager', 'scripts', 'tests'];
const files = [];

function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (['.js', '.mjs'].includes(extname(entry.name))) files.push(path);
  }
}

for (const directory of sourceRoots.map(path => join(root, path))) collect(directory);
JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'));

const forbidden = ['server.mjs', 'work-server.mjs', 'postgres-db.mjs', 'public/work-cabinet.js', 'public/work-cabinet.css', 'public/work-cabinet.html'];
for (const path of forbidden) {
  if (existsSync(join(repositoryRoot, path)) || existsSync(join(root, path))) throw new Error(`Устаревший рабочий файл остался в корне: ${path}`);
}

const listed = files.map(file => relative(root, file).replaceAll('\\', '/'));
if (!listed.includes('src/server/index.mjs') || !listed.includes('public/manager/app.js')) throw new Error('Не найдены обязательные точки приложения.');

console.log(`Найдено файлов JavaScript: ${files.length}. Структура исходников корректна.`);
