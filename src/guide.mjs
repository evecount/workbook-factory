// Lazy-guide engine: buyer answers in, a tailored 100-task plan out.
// Deterministic placeholder substitution and simple channel/hours rules.
// No AI, no clock, no randomness.

import { sanitiseWinAnsi } from './pdf.mjs';
import {
  ALLOWED_PLACEHOLDERS, GUIDES, STAGES, findPlaceholders, getGuide, stageForTask,
} from './guides/index.mjs';

export const GUIDE_ANSWER_LIMITS = Object.freeze({
  name: 50,
  email: 254,
  niche: 80,
  market: 80,
});

export const GUIDE_QUESTIONS = Object.freeze([
  { id: 'guide', key: 'guide', type: 'guide', required: true, prompt: 'Which Lazy Girl Job guide shall we make you?' },
  { id: 'name', key: 'name', type: 'text', required: true, maxLength: GUIDE_ANSWER_LIMITS.name, prompt: 'What name goes on the cover?' },
  { id: 'email', key: 'email', type: 'email', required: true, maxLength: GUIDE_ANSWER_LIMITS.email, prompt: 'Where should we email the download link?' },
  { id: 'niche', key: 'niche', type: 'text', required: true, maxLength: GUIDE_ANSWER_LIMITS.niche, prompt: 'Which niche will this agency serve?' },
  { id: 'market', key: 'market', type: 'text', required: true, maxLength: GUIDE_ANSWER_LIMITS.market, prompt: 'Which market or city are you selling into?' },
  { id: 'channel', key: 'channel', type: 'choice', required: true, prompt: 'Which channel will you lead with?' },
  { id: 'hours', key: 'hours', type: 'choice', required: true, prompt: 'How many hours a week can you honestly give this?' },
  { id: 'startDate', key: 'startDate', type: 'date', required: true, prompt: 'When do you want to start?' },
  { id: 'adult', key: 'adult', type: 'confirm', required: true, prompt: 'And you are 18 or over? These guides are made for adults.' },
]);

function invalid(field, message) {
  const error = new Error(message);
  error.status = 422;
  error.field = field;
  return error;
}

function cleanText(input, field, label, max) {
  const raw = input[field];
  if (typeof raw !== 'string') throw invalid(field, `${label} is required.`);
  const value = sanitiseWinAnsi(raw).replace(/\s+/g, ' ').trim();
  if (!value) throw invalid(field, `${label} is required.`);
  if (value.length > max) throw invalid(field, `${label} must be ${max} characters or fewer.`);
  return value;
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function validateEmail(value) {
  if (typeof value !== 'string') throw invalid('email', 'Email is required.');
  const email = value.trim().toLowerCase();
  if (!email) throw invalid('email', 'Email is required.');
  if (email.length > GUIDE_ANSWER_LIMITS.email) {
    throw invalid('email', `Email must be ${GUIDE_ANSWER_LIMITS.email} characters or fewer.`);
  }
  if (!EMAIL_RE.test(email) || email.includes('..')) {
    throw invalid('email', 'Enter a real email address.');
  }
  return email;
}

function cleanStartDate(input) {
  const raw = input.startDate;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    throw invalid('startDate', 'Start date must be a date in YYYY-MM-DD form.');
  }
  const value = raw.trim();
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!real || year < 2000 || year > 2100) {
    throw invalid('startDate', 'Start date must be a real date between 2000 and 2100.');
  }
  return value;
}

function cleanChoice(input, field, options, label) {
  const raw = input[field];
  const asNumber = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (options.includes(asNumber)) return asNumber;
  if (typeof raw === 'string' && options.includes(raw.trim())) return raw.trim();
  throw invalid(field, `${label} must be one of ${options.join(', ')}.`);
}

export function validateGuideAnswers(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('answers', 'Answers must be an object.');
  }
  const slug = typeof input.guide === 'string' ? input.guide.trim() : '';
  const guide = getGuide(slug);
  if (!guide) throw invalid('guide', 'Choose one of the Lazy Girl Job guides on offer.');
  if (input.adult !== true) {
    throw invalid('adult', 'These guides are for adults; please confirm you are 18 or over.');
  }
  const channelIds = guide.channels.map((c) => c.id);
  return {
    product: 'lazy-guide',
    guide: slug,
    name: cleanText(input, 'name', 'Your name', GUIDE_ANSWER_LIMITS.name),
    email: validateEmail(input.email),
    niche: cleanText(input, 'niche', 'Your niche', GUIDE_ANSWER_LIMITS.niche),
    market: cleanText(input, 'market', 'Your market', GUIDE_ANSWER_LIMITS.market),
    channel: cleanChoice(input, 'channel', channelIds, 'Channel'),
    hours: cleanChoice(input, 'hours', guide.hoursOptions, 'Hours'),
    startDate: cleanStartDate(input),
    adult: true,
  };
}

function channelLabel(guide, channelId) {
  return guide.channels.find((c) => c.id === channelId)?.label ?? channelId;
}

export function placeholderValues(guide, answers) {
  return {
    niche: answers.niche,
    market: answers.market,
    channel: channelLabel(guide, answers.channel),
    hours: String(answers.hours),
  };
}

export function substitutePlaceholders(text, values) {
  const source = String(text ?? '');
  const unknown = findPlaceholders(source).filter((name) => !ALLOWED_PLACEHOLDERS.includes(name));
  if (unknown.length) {
    throw invalid('guide', `Unknown placeholder {{${unknown[0]}}}.`);
  }
  return source.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, name) => {
    const key = name.trim();
    if (!ALLOWED_PLACEHOLDERS.includes(key) || values[key] == null) {
      throw invalid('guide', `Unknown placeholder {{${key}}}.`);
    }
    return String(values[key]);
  });
}

function extraMatches(extra, answers) {
  const when = extra.when ?? {};
  if (when.channel != null && when.channel !== answers.channel) return false;
  if (when.hours != null && Number(when.hours) !== Number(answers.hours)) return false;
  return true;
}

/**
 * Tailor a validated guide to one buyer's answers. Same answers, same tasks.
 */
export function tailorGuide(input) {
  const answers = input?.product === 'lazy-guide' && GUIDES[input.guide]
    ? input
    : validateGuideAnswers(input);
  const guide = getGuide(answers.guide);
  const values = placeholderValues(guide, answers);
  const tasks = guide.tasks.map((task) => {
    const extras = (task.extras ?? [])
      .filter((extra) => extraMatches(extra, answers))
      .map((extra) => substitutePlaceholders(extra.text, values));
    return {
      n: task.n,
      stage: stageForTask(task.n).id,
      title: substitutePlaceholders(task.title, values),
      body: substitutePlaceholders(task.body, values),
      extras,
    };
  });
  return {
    guide,
    answers,
    values,
    stages: STAGES.map((stage) => ({
      ...stage,
      tasks: tasks.filter((task) => task.n >= stage.from && task.n <= stage.to),
    })),
    tasks,
  };
}

export function isGuideAnswers(input) {
  const answers = input?.answers ?? input;
  return Boolean(answers && typeof answers === 'object' && typeof answers.guide === 'string' && answers.guide);
}
