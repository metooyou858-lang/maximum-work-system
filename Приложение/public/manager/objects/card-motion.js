import { manager } from '../management/manager-state.js';
import { objectBlockEntryFrames, animateObjectTitle, objectBodyEntryFrames } from '../management/section-motion.js';

let animatedObjectId = null;

let objectEntryAnimations = [];

function finishObjectEntry() {
  for (const animation of objectEntryAnimations) {
    if (animation.playState !== 'idle' && animation.playState !== 'finished') animation.finish();
  }
  objectEntryAnimations = [];
}

export function animateObjectEntry() {
  finishObjectEntry();
  const page = document.querySelector('.object-page');
  const objectId = page ? manager.viewing?.id : null;
  const changed = objectId !== animatedObjectId;
  animatedObjectId = objectId;
  if (!page || !changed || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const openedAt = performance.now();
  const lookup = (selector) => page.querySelector(selector);
  const groups = [
    ...page.querySelectorAll('.object-metric'),
    ...[
      '.object-overview-heading',
      '.object-phases',
      '.object-information',
      '.object-completion-documents',
      '.object-materials',
      '.object-record-trail',
    ]
      .map(lookup)
      .filter(Boolean),
  ];
  const style = getComputedStyle(page);
  const entryEase = style.getPropertyValue('--object-motion-entry-ease').trim();
  const blockStagger = parseFloat(style.getPropertyValue('--object-motion-stagger'));
  const play = (node, frames, timing) => {
    if (node) objectEntryAnimations.push(node.animate(frames, { fill: 'backwards', easing: entryEase, ...timing }));
  };
  groups.forEach((node, index) =>
    play(node, objectBlockEntryFrames, {
      duration: parseFloat(style.getPropertyValue('--object-motion-entry')),
      delay: index < 4 ? 120 + index * blockStagger : 500 + (index - 4) * 110,
    }),
  );
  animateObjectTitle(page, play, parseFloat(style.getPropertyValue('--object-motion-title')));
  const textFrames = [
    { opacity: 0, transform: 'translateY(8px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ];
  const textDuration = parseFloat(style.getPropertyValue('--object-motion-text'));
  [page.querySelector('.object-kicker'), page.querySelector('.object-stage-badge')].forEach((node, index) =>
    play(node, textFrames, { duration: textDuration, delay: index * 45 }),
  );
  const bodyDuration = parseFloat(style.getPropertyValue('--object-motion-body'));
  const revealText = (node, delay, duration = bodyDuration) =>
    play(node, objectBodyEntryFrames, { duration, delay, easing: 'cubic-bezier(.22,.61,.36,1)' });
  page.querySelectorAll('.object-metric').forEach((tile, index) => {
    const offset = index * blockStagger;
    revealText(tile.querySelector('.object-metric-label'), 270 + offset);
    revealText(tile.querySelector(':scope > strong'), 410 + offset);
    revealText(tile.querySelector(':scope > p'), 540 + offset);
    revealText(tile.querySelector('.object-metric-availability'), 650 + offset);
  });
  revealText(page.querySelector('.object-overview-heading h2'), 620);
  revealText(page.querySelector('.object-overview-heading > span'), 700);
  revealText(page.querySelector('.object-phases > .object-section-title h2'), 720);
  revealText(page.querySelector('.object-information .object-section-title h2'), 830);
  page.querySelectorAll('.object-phase-list > li').forEach((phase, index) => {
    const start = 850 + index * 100;
    play(
      phase.querySelector('.object-phase-marker'),
      [
        { opacity: 0, transform: 'scale(.7)' },
        { opacity: 1, transform: 'scale(1)' },
      ],
      { duration: 550, delay: start - 60 },
    );
    revealText(phase.querySelector('.object-phase-heading'), start);
    phase
      .querySelectorAll(':scope > div > p')
      .forEach((paragraph, line) => revealText(paragraph, start + 110 + line * 50));
    revealText(phase.querySelector('.object-production'), start + 180);
  });
  const informationRows = page.querySelectorAll(
    [
      '.object-info-group-heading',
      '.object-info-values > div',
      '.object-info-note > p',
      '.object-contact-list > li',
      '.object-info-group > p',
      '.object-info-group > .object-contract-file',
      '.object-location-meta > p',
    ].join(', '),
  );
  const rowStagger = Math.min(75, 650 / Math.max(1, informationRows.length - 1));
  informationRows.forEach((row, index) => {
    const start = 950 + index * rowStagger;
    const label = row.querySelector(':scope > dt');
    revealText(label || row, start);
    if (label) revealText(row.querySelector(':scope > dd'), start + 90);
  });
  const revealRows = (selector, start) => {
    const rows = page.querySelectorAll(selector);
    const step = Math.min(70, (1700 - start) / Math.max(1, rows.length - 1));
    rows.forEach((row, index) => revealText(row, start + index * step));
  };
  revealRows(
    '.object-handover-heading, .object-document-list > li, .object-completion-documents > .object-placeholder',
    1080,
  );
  revealRows(
    '.object-transfer-heading, .object-transfer-match, .object-transfer-change, .object-openings > summary',
    1150,
  );

  const animations = objectEntryAnimations;
  const finish = () => {
    page.removeEventListener('focusin', finishOnFocus);
    page.removeEventListener('click', finish);
    if (animations === objectEntryAnimations) finishObjectEntry();
  };
  const finishOnFocus = (event) => {
    if (event.target.matches(':focus-visible')) finish();
  };
  // Finish after activation so pointerdown cannot move the target before pointerup.
  page.addEventListener('click', finish);
  page.addEventListener('focusin', finishOnFocus);
  return (panel) => {
    if (
      !panel.isConnected ||
      animations !== objectEntryAnimations ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const elapsed = performance.now() - openedAt;
    const firstDelay = Math.max(0, 1080 - elapsed);
    panel
      .querySelectorAll(
        '.materials-heading .object-section-title, .materials-actions, .materials-empty, .materials-summary > li',
      )
      .forEach((row, index) => {
        const delay = firstDelay + Math.min(index * 50, 400);
        const duration = Math.min(bodyDuration, 2400 - elapsed - delay);
        if (duration > 0) revealText(row, delay, duration);
      });
  };
}

export function resetObjectEntry() {
  finishObjectEntry();
  animatedObjectId = null;
}
