import { posix } from 'node:path';

const contentTypes = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};
const routes = new Map([['', { file: 'index.html', type: 'text/html; charset=utf-8' }]]);

function addFile(file) {
  routes.set(file, { file, type: contentTypes[posix.extname(file)] });
}

for (const file of [
  'app.js', 'styles.css', 'fonts/Manrope.ttf',
  'fonts/Manrope-Medium.woff2', 'fonts/Manrope-SemiBold.woff2', 'fonts/Manrope-Bold.woff2',
]) addFile(file);

const movedFiles = {
  objects: [
    'object-editor.js', 'object-form.js', 'object-map.js', 'object-materials.js',
    'object-materials.css', 'object-payment-import.js', 'objects-list.js',
  ],
  employee: [
    'employee-cabinet.js', 'employee-cabinet.css', 'employee-profile-photo.js',
    'employee-profile-results.js', 'employee-report.js', 'employee-report.css',
    'employee-stock.js', 'employee-visit-events.js', 'employee-work-plan.js',
  ],
  reports: ['report-measurements.js', 'report-revision.js'],
  warehouse: ['supply-view.js', 'warehouse-view.js'],
  settings: ['contact-level-settings.js'],
  shared: ['access-policy.js', 'document-submission.js', 'phone.js'],
};
for (const [directory, files] of Object.entries(movedFiles)) {
  for (const name of files) {
    const file = `${directory}/${name}`;
    addFile(file);
    routes.set(name, { redirect: file });
  }
}

export function publicAssetFor(pathname) {
  const prefix = pathname.startsWith('/manager/') ? '/manager/' : '/';
  return routes.get(pathname.slice(prefix.length));
}
