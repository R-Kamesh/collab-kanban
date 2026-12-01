/** Workflow states. `color` drives the status glyph; `progress` is how full the glyph is. */
export const STATUS_META = Object.freeze({
  BACKLOG: { title: 'Backlog', short: 'Backlog', color: '#8b8b93', progress: 0 },
  IN_PROGRESS: { title: 'In Progress', short: 'Doing', color: '#f5a524', progress: 0.5 },
  IN_REVIEW: { title: 'In Review', short: 'Review', color: '#9b7bf7', progress: 0.75 },
  DONE: { title: 'Done', short: 'Done', color: '#3dd68c', progress: 1 },
});

export const STATUSES = Object.keys(STATUS_META);

export const PRIORITY_META = Object.freeze({
  NONE: { label: 'No priority', color: '#8b8b93', bars: 0 },
  LOW: { label: 'Low', color: '#60a5fa', bars: 1 },
  MEDIUM: { label: 'Medium', color: '#f5a524', bars: 2 },
  HIGH: { label: 'High', color: '#fb7a3c', bars: 3 },
  URGENT: { label: 'Urgent', color: '#f4555a', bars: 4 },
});

export const PRIORITIES = Object.keys(PRIORITY_META);

/** Deterministic hue per label so the same label always gets the same dot colour. */
const LABEL_HUES = ['#60a5fa', '#3dd68c', '#f5a524', '#f472b6', '#9b7bf7', '#2dd4bf', '#fb7a3c', '#a3e635'];

export function labelColor(label) {
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) {
    hash = (hash * 31 + label.charCodeAt(i)) | 0;
  }
  return LABEL_HUES[Math.abs(hash) % LABEL_HUES.length];
}

export function initials(name) {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

/** Due dates are stored as UTC midnight, so format them in UTC to avoid off-by-one days. */
export function formatDueDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function toDateInputValue(value) {
  if (!value) return '';
  return new Date(value).toISOString().slice(0, 10);
}

function todayUtc() {
  const today = new Date();
  return Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
}

export function isOverdue(value, status) {
  if (!value || status === 'DONE') return false;
  return new Date(value).getTime() < todayUtc();
}

export function isDueSoon(value, status) {
  if (!value || status === 'DONE') return false;
  const diffDays = (new Date(value).getTime() - todayUtc()) / 86400000;
  return diffDays >= 0 && diffDays <= 2;
}

export function relativeTime(value) {
  if (!value) return '';
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(value).toLocaleDateString();
}

export function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** True when focus is in a text field, so single-key shortcuts don't hijack typing. */
export function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';
