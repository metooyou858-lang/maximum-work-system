import { mobileMenuViewport, sectionMotion } from '../shared/cabinet-dom.js';

export const sectionExitDuration = 180;

const selectionMoveDuration = 500;

export function sidebarItemBox(sidebar, item) {
  const frame = sidebar.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  return {
    x: box.left - frame.left + sidebar.scrollLeft - sidebar.clientLeft,
    y: box.top - frame.top + sidebar.scrollTop - sidebar.clientTop,
    width: box.width,
    height: box.height,
  };
}

export function beginSidebarSelection(sidebar, target) {
  if (mobileMenuViewport.matches) return null;
  const previousMarker = sidebar.querySelector('.sidebar-selection-motion');
  const source = previousMarker || sidebar.querySelector('[aria-current="page"]');
  if (!source || source.closest('details:not([open])')) return null;
  const from = sidebarItemBox(sidebar, source);
  const to = sidebarItemBox(sidebar, target);
  if (!from.width || !to.width || !to.height) return null;

  const distance = to.y - from.y;
  const extension = Math.min(Math.abs(distance), to.height + 8);
  const drift = (Math.abs(distance) - extension) * 0.4;
  const left = Math.min(from.x, to.x);
  const stretch = {
    x: left,
    y: distance < 0 ? from.y - extension - drift : from.y + drift,
    width: Math.max(from.x + from.width, to.x + to.width) - left,
    height: Math.max(from.height, to.height + extension),
  };

  const marker = document.createElement('span');
  marker.className = 'sidebar-selection-motion';
  marker.setAttribute('aria-hidden', 'true');
  Object.assign(marker.style, { width: `${to.width}px`, height: `${to.height}px` });
  const transform = (box) =>
    `translate(${box.x}px, ${box.y}px) scale(${box.width / to.width}, ${box.height / to.height})`;
  previousMarker?.getAnimations().forEach((animation) => animation.cancel());
  previousMarker?.remove();
  sidebar.prepend(marker);
  const animation = marker.animate(
    [
      { transform: transform(from), offset: 0 },
      { transform: transform(stretch), offset: 0.42 },
      { transform: transform(to), offset: 1 },
    ],
    { duration: selectionMoveDuration, easing: 'cubic-bezier(.3,.15,.25,1)', fill: 'both' },
  );

  const listeners = new AbortController();
  const interrupt = () => animation.cancel();
  window.addEventListener('resize', interrupt, { signal: listeners.signal });
  sectionMotion.addEventListener('change', interrupt, { signal: listeners.signal });
  document.addEventListener('visibilitychange', interrupt, { signal: listeners.signal });
  const cleanup = () => {
    listeners.abort();
    marker.remove();
  };
  animation.finished.then(cleanup, cleanup);
  return { marker, animation, to };
}

export const objectBlockEntryFrames = [
  { opacity: 0, transform: 'translateY(24px) scale(.985)' },
  { opacity: 1, transform: 'translateY(0) scale(1)' },
];

export const objectBodyEntryFrames = [
  { opacity: 0, transform: 'translateY(16px)', clipPath: 'inset(0 0 100% 0)' },
  { opacity: 1, transform: 'translateY(0)', clipPath: 'inset(0)' },
];

export function animateObjectTitle(page, play, duration) {
  const letters = page.querySelectorAll('.object-title-letter');
  const stagger = Math.min(22, 700 / Math.max(1, letters.length - 1));
  letters.forEach((letter, index) =>
    play(letter, [{ transform: 'translateY(115%) rotate(6deg)' }, { transform: 'translateY(0) rotate(0)' }], {
      duration,
      delay: index * stagger,
    }),
  );
}

function objectsListEntryAnimations(page) {
  // Measure before animating. Entries below the fold are ready immediately on scroll.
  const visibleEntries = [];
  for (const entry of page.querySelectorAll('.objects-grid > li, .objects-table tbody > tr, .objects-empty')) {
    const bounds = entry.getBoundingClientRect();
    if (bounds.top >= window.innerHeight) break;
    if (bounds.bottom > 0) visibleEntries.push(entry);
  }
  const style = getComputedStyle(page);
  const timing = (name) => parseFloat(style.getPropertyValue('--object-motion-' + name));
  const easing = style.getPropertyValue('--object-motion-entry-ease').trim();
  const animations = [];
  const play = (node, frames, options) => {
    animations.push(node.animate(frames, { fill: 'backwards', easing, ...options }));
  };
  animateObjectTitle(page, play, timing('title'));
  const controlDuration = timing('text');
  const controls = page.querySelectorAll(
    '.objects-heading p, #create, .objects-toolbar > *, .objects-filters > button, #objects-result-count, .objects-table thead',
  );
  controls.forEach((control, index) =>
    play(
      control,
      [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: controlDuration, delay: 60 + index * 40 },
    ),
  );

  const blockDuration = timing('entry');
  const textDuration = timing('body');
  const stagger = timing('stagger');
  visibleEntries.forEach((entry, index) => {
    const delay = 360 + Math.min(index * stagger, 650);
    play(entry, objectBlockEntryFrames, { duration: blockDuration, delay });
    const parts = entry.querySelectorAll(
      '.objects-card-head, .objects-card-facts > div, .objects-card-note, .objects-card-stage, footer, td, :scope.objects-empty > *',
    );
    parts.forEach((part, step) =>
      play(part, objectBodyEntryFrames, { duration: textDuration, delay: delay + 100 + step * 65 }),
    );
  });
  return animations;
}

export function animateSectionEntry(page) {
  const isObjectsList = page.classList.contains('object-list-page');
  const entrance = isObjectsList
    ? objectsListEntryAnimations(page)
    : Array.from(page.children)
        .filter((group) => group.getClientRects().length)
        .map((group, index) =>
          group.animate(
            [
              { opacity: 0, transform: 'translateY(18px)' },
              { opacity: 1, transform: 'none' },
            ],
            {
              duration: 480,
              delay: Math.min(index, 5) * 60,
              easing: 'cubic-bezier(.16,1,.3,1)',
              fill: 'backwards',
            },
          ),
        );
  const listener = new AbortController();
  const finish = () => entrance.forEach((animation) => animation.finish());
  page.addEventListener(isObjectsList ? 'click' : 'pointerdown', finish, {
    capture: isObjectsList,
    signal: listener.signal,
  });
  page.addEventListener(
    'focusin',
    (event) => {
      if (!isObjectsList || event.target.matches(':focus-visible')) finish();
    },
    { signal: listener.signal },
  );
  if (isObjectsList) page.addEventListener('input', finish, { capture: true, signal: listener.signal });
  sectionMotion.addEventListener('change', finish, { signal: listener.signal });
  document.addEventListener('visibilitychange', finish, { signal: listener.signal });
  Promise.allSettled(entrance.map((animation) => animation.finished)).then(() => listener.abort());
}
