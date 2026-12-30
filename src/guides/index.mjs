// Lazy Girl Jobs guide registry.
//
// A guide is content, not code: metadata, closed choices, and 100 tasks.
// Future guides are added by dropping a data file in this folder and listing
// it below. The engine in guide.mjs and the renderer in guidePdf.mjs stay
// unchanged.
//
// House rules: adults only, no earnings promises, WinAnsi/Latin-1 text,
// deterministic placeholders only ({{niche}} {{market}} {{channel}} {{hours}}).

import { sanitiseWinAnsi } from '../pdf.mjs';
import marketingAgency from './marketing-agency.mjs';

export const ALLOWED_PLACEHOLDERS = Object.freeze(['niche', 'market', 'channel', 'hours']);
export const STAGES = Object.freeze([
  { id: 'setup', title: 'Setup', from: 1, to: 40 },
  { id: 'launch', title: 'Launch', from: 41, to: 75 },
  { id: 'scale', title: 'Scale', from: 76, to: 100 },
]);

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const GUIDE_LIST = [marketingAgency];

export function stageForTask(n) {
  return STAGES.find((stage) => n >= stage.from && n <= stage.to) ?? null;
}

function fail(message) {
  const error = new Error(message);
  error.status = 500;
  return error;
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

export function findPlaceholders(text) {
  const found = [];
  const source = String(text ?? '');
  PLACEHOLDER_RE.lastIndex = 0;
  let match;
  while ((match = PLACEHOLDER_RE.exec(source))) found.push(match[1].trim());
  return found;
}

function assertWinAnsi(label, text) {
  const clean = sanitiseWinAnsi(text);
  if (/[^\x00-\xff]/.test(clean)) {
    throw fail(`${label} is not WinAnsi/Latin-1 compatible.`);
  }
}

function assertPlaceholders(label, text) {
  for (const name of findPlaceholders(text)) {
    if (!ALLOWED_PLACEHOLDERS.includes(name)) {
      throw fail(`${label} uses unknown placeholder {{${name}}}.`);
    }
  }
  if (/\{\{|\}\}/.test(String(text).replace(PLACEHOLDER_RE, ''))) {
    throw fail(`${label} has a malformed placeholder.`);
  }
}

/**
 * Validate a guide definition. Throws if the catalog entry is incomplete,
 * uses unknown placeholders, or cannot print in WinAnsi.
 */
export function validateGuideDefinition(guide) {
  if (!guide || typeof guide !== 'object') throw fail('Guide must be an object.');
  for (const key of ['slug', 'title', 'tagline', 'buyer', 'effort', 'disclaimer']) {
    if (typeof guide[key] !== 'string' || !guide[key].trim()) {
      throw fail(`Guide ${guide.slug ?? '?'} is missing ${key}.`);
    }
  }
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(guide.slug)) {
    throw fail(`Guide slug ${guide.slug} is not a safe slug.`);
  }
  if (!Array.isArray(guide.accent) || guide.accent.length !== 3
    || guide.accent.some((v) => typeof v !== 'number' || v < 0 || v > 1)) {
    throw fail(`Guide ${guide.slug} accent must be [r, g, b] in 0-1.`);
  }
  if (!/no promise of clients, income, or results/i.test(guide.disclaimer)
    && !/no earnings/i.test(guide.disclaimer)
    && !/makes no promise/i.test(guide.disclaimer)) {
    throw fail(`Guide ${guide.slug} needs a plain no-earnings disclaimer.`);
  }
  if (!Array.isArray(guide.channels) || guide.channels.length < 2) {
    throw fail(`Guide ${guide.slug} needs channel choices.`);
  }
  const channelIds = new Set();
  for (const channel of guide.channels) {
    if (!channel?.id || !channel?.label) throw fail(`Guide ${guide.slug} has a bad channel.`);
    channelIds.add(channel.id);
  }
  if (!Array.isArray(guide.hoursOptions) || guide.hoursOptions.length < 2
    || guide.hoursOptions.some((h) => !Number.isInteger(h) || h <= 0)) {
    throw fail(`Guide ${guide.slug} needs hours choices.`);
  }
  if (!Array.isArray(guide.tasks) || guide.tasks.length !== 100) {
    throw fail(`Guide ${guide.slug} must have exactly 100 tasks.`);
  }

  const hoursSet = new Set(guide.hoursOptions);
  for (let i = 0; i < 100; i += 1) {
    const task = guide.tasks[i];
    const expected = i + 1;
    if (!task || task.n !== expected) {
      throw fail(`Guide ${guide.slug} task ${expected} is missing or misnumbered.`);
    }
    if (typeof task.title !== 'string' || !task.title.trim()) {
      throw fail(`Guide ${guide.slug} task ${expected} needs a title.`);
    }
    if (typeof task.body !== 'string' || !task.body.trim()) {
      throw fail(`Guide ${guide.slug} task ${expected} needs a body.`);
    }
    const stage = stageForTask(task.n);
    if (!stage) throw fail(`Guide ${guide.slug} task ${expected} is outside the three stages.`);
    if (task.extras != null) {
      if (!Array.isArray(task.extras)) throw fail(`Guide ${guide.slug} task ${expected} extras must be an array.`);
      for (const extra of task.extras) {
        if (!extra || typeof extra.text !== 'string' || !extra.text.trim()) {
          throw fail(`Guide ${guide.slug} task ${expected} has an empty extra line.`);
        }
        const when = extra.when ?? {};
        if (when.channel != null && !channelIds.has(when.channel)) {
          throw fail(`Guide ${guide.slug} task ${expected} extra uses unknown channel ${when.channel}.`);
        }
        if (when.hours != null && !hoursSet.has(when.hours)) {
          throw fail(`Guide ${guide.slug} task ${expected} extra uses unknown hours ${when.hours}.`);
        }
        if (when.channel == null && when.hours == null) {
          throw fail(`Guide ${guide.slug} task ${expected} extra needs a channel or hours condition.`);
        }
      }
    }
  }

  for (const text of collectStrings(guide)) {
    assertPlaceholders(`Guide ${guide.slug}`, text);
    assertWinAnsi(`Guide ${guide.slug}`, text);
  }
  return guide;
}

for (const guide of GUIDE_LIST) {
  validateGuideDefinition(guide);
  Object.freeze(guide);
}

export const GUIDES = Object.freeze(
  Object.fromEntries(GUIDE_LIST.map((guide) => [guide.slug, guide])),
);

export function getGuide(slug) {
  return GUIDES[slug] ?? null;
}

/** Shopfront metadata. Never includes the 100 tasks. */
export function listGuides() {
  return GUIDE_LIST.map(({
    slug, title, tagline, buyer, accent, effort, disclaimer, channels, hoursOptions, questions,
  }) => ({
    slug,
    title,
    tagline,
    buyer,
    accent: [...accent],
    effort,
    disclaimer,
    channels: channels.map((c) => ({ ...c })),
    hoursOptions: [...hoursOptions],
    questions: questions.map((q) => ({ ...q })),
    kind: 'lazy-guide',
  }));
}
