import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, CalendarDays, Check, Loader2, RefreshCw, Tag, Trash2, X } from 'lucide-react';
import { useBoardStore } from '../store/useBoardStore';
import { apiErrorMessage } from '../api/axiosClient';
import { Avatar, PriorityIcon, StatusIcon } from './Glyphs';
import {
  PRIORITIES,
  PRIORITY_META,
  STATUSES,
  STATUS_META,
  labelColor,
  modKey,
  relativeTime,
  toDateInputValue,
} from '../lib/ui';

const EDITABLE_FIELDS = ['title', 'description', 'status', 'priority', 'assigneeId', 'labels', 'dueDate'];

function formFromTask(task) {
  return {
    title: task.title || '',
    description: task.description || '',
    status: task.status || 'BACKLOG',
    priority: task.priority || 'NONE',
    assigneeId: task.assigneeId || '',
    labels: (task.labels || []).join(', '),
    dueDate: toDateInputValue(task.dueDate),
  };
}

function blankForm(status) {
  return { title: '', description: '', status, priority: 'NONE', assigneeId: '', labels: '', dueDate: '' };
}

function parseLabels(value) {
  return Array.from(
    new Set(
      value
        .split(',')
        .map((label) => label.trim())
        .filter(Boolean)
        .map((label) => label.slice(0, 32))
    )
  ).slice(0, 10);
}

/** Convert form values to API values. */
function toPayload(form) {
  return {
    title: form.title.trim(),
    description: form.description,
    status: form.status,
    priority: form.priority,
    assigneeId: form.assigneeId || null,
    labels: parseLabels(form.labels),
    dueDate: form.dueDate || null,
  };
}

function diffPayload(current, original) {
  const changes = {};
  EDITABLE_FIELDS.forEach((field) => {
    const a = current[field];
    const b = original[field];
    const equal = Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b;
    if (!equal) changes[field] = a;
  });
  return changes;
}

function useAutoGrow(ref, value) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

function Property({ label, children }) {
  return (
    <div>
      <span className="label">{label}</span>
      {children}
    </div>
  );
}

function IconSelect({ icon, value, onChange, children }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 items-center">{icon}</span>
      <select className="select pl-8" value={value} onChange={onChange}>
        {children}
      </select>
    </div>
  );
}

function PanelBody({ isNew, canDelete, members, boardKey, onClose }) {
  const taskDetail = useBoardStore((s) => s.taskDetail);
  const loading = useBoardStore((s) => s.taskDetailLoading);
  const loadError = useBoardStore((s) => s.taskDetailError);
  const remoteChange = useBoardStore((s) => s.remoteDetailChange);
  const newTaskStatus = useBoardStore((s) => s.newTaskStatus);
  const createTask = useBoardStore((s) => s.createTask);
  const updateTask = useBoardStore((s) => s.updateTask);
  const deleteTask = useBoardStore((s) => s.deleteTask);
  const addComment = useBoardStore((s) => s.addComment);

  const [form, setForm] = useState(() => (isNew ? blankForm(newTaskStatus) : null));
  const [original, setOriginal] = useState(() => (isNew ? toPayload(blankForm(newTaskStatus)) : null));
  const [baseVersion, setBaseVersion] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [savedAt, setSavedAt] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [staleNotice, setStaleNotice] = useState(null);
  const [comment, setComment] = useState('');
  const [commenting, setCommenting] = useState(false);
  const titleRef = useRef(null);
  const descriptionRef = useRef(null);

  useAutoGrow(titleRef, form ? form.title : '');
  useAutoGrow(descriptionRef, form ? form.description : '');

  const membersById = useMemo(() => Object.fromEntries(members.map((m) => [m._id, m])), [members]);

  const resetFrom = (task) => {
    const next = formFromTask(task);
    setForm(next);
    setOriginal(toPayload(next));
    setBaseVersion(task.version);
    setConflict(null);
    setStaleNotice(null);
  };

  useEffect(() => {
    if (!isNew && taskDetail && form === null) resetFrom(taskDetail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, taskDetail]);

  const changes = useMemo(() => (form && original ? diffPayload(toPayload(form), original) : {}), [form, original]);
  const dirty = Object.keys(changes).length > 0;

  // A teammate edited this task while it is open.
  useEffect(() => {
    if (isNew || !remoteChange || !taskDetail || remoteChange.version <= (baseVersion ?? -1)) return;
    if (dirty) {
      setStaleNotice(remoteChange);
    } else {
      resetFrom(taskDetail);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteChange]);

  useEffect(() => {
    if (isNew && titleRef.current) titleRef.current.focus();
  }, [isNew]);

  const setField = (field) => (event) => {
    setSavedAt(null);
    setForm((current) => ({ ...current, [field]: event.target.value }));
  };

  const save = async (versionOverride) => {
    if (!form || saving) return;
    setError(null);
    const payload = toPayload(form);
    if (!payload.title) {
      setError('Give the task a title first.');
      titleRef.current && titleRef.current.focus();
      return;
    }

    setSaving(true);
    try {
      if (isNew) {
        await createTask(payload);
        onClose();
        return;
      }
      if (!dirty) return;
      const result = await updateTask(taskDetail._id, changes, versionOverride ?? baseVersion);
      if (result.ok) {
        resetFrom(result.task);
        setSavedAt(Date.now());
      } else {
        setConflict(result.conflict);
        setStaleNotice(null);
      }
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save task'));
    } finally {
      setSaving(false);
    }
  };

  // ⌘/Ctrl + Enter saves from anywhere in the panel.
  useEffect(() => {
    const onKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleDelete = async () => {
    if (!taskDetail) return;
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Delete ${boardKey}-${taskDetail.number}? This cannot be undone.`)) return;
    try {
      await deleteTask(taskDetail._id);
      onClose();
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not delete task'));
    }
  };

  const submitComment = async (event) => {
    if (event) event.preventDefault();
    const body = comment.trim();
    if (!body || !taskDetail || commenting) return;
    setCommenting(true);
    try {
      await addComment(taskDetail._id, body);
      setComment('');
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not add comment'));
    } finally {
      setCommenting(false);
    }
  };

  if (!isNew && loading) {
    return (
      <div className="flex-1 space-y-4 p-8">
        <div className="skeleton h-4 w-24" />
        <div className="skeleton h-8 w-3/4" />
        <div className="skeleton h-24 w-full" />
        <div className="skeleton h-4 w-1/2" />
      </div>
    );
  }

  if (!isNew && (loadError || !taskDetail || !form)) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-muted">
        <AlertTriangle className="h-6 w-6 text-warning" />
        {loadError || 'Task not available'}
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    );
  }

  const labels = parseLabels(form.labels);
  const assignee = form.assigneeId ? membersById[form.assigneeId] : null;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        <span className="flex items-center gap-1.5 rounded-md bg-sunken px-2 py-1 font-mono text-2xs font-medium text-muted">
          <StatusIcon status={form.status} size={12} />
          {isNew ? `${boardKey} · new` : `${boardKey}-${taskDetail.number}`}
        </span>
        {!isNew && <span className="font-mono text-2xs text-faint">v{baseVersion}</span>}
        {savedAt && (
          <span className="inline-flex animate-pop-in items-center gap-1 text-2xs font-medium text-success">
            <Check className="h-3 w-3" /> Saved
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {!isNew && canDelete && (
            <button type="button" className="btn-icon hover:text-danger" onClick={handleDelete} title="Delete task">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_256px] md:overflow-hidden">
        {/* Main column */}
        <div className="scrollbar-thin min-w-0 px-6 py-6 md:overflow-y-auto md:px-10">
          {conflict && (
            <div className="mb-5 animate-pop-in rounded-xl border border-warning/30 bg-warning/[0.07] p-3.5 text-[13px]">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="flex-1">
                  <p className="font-medium text-ink">Someone saved this task while you were editing.</p>
                  <p className="mt-0.5 text-muted">
                    It's now at v{conflict.version}. Keep your changes and overwrite theirs, or discard yours.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => save(conflict.version)} disabled={saving}>
                      Overwrite with mine
                    </button>
                    <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => resetFrom(conflict)}>
                      Discard mine
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {staleNotice && !conflict && (
            <div className="mb-5 flex animate-pop-in items-center gap-2.5 rounded-xl border border-info/30 bg-info/[0.07] p-3 text-[13px]">
              <RefreshCw className="h-4 w-4 shrink-0 text-info" />
              <span className="flex-1 text-ink">
                <strong className="font-medium">{staleNotice.actor ? staleNotice.actor.name : 'Someone'}</strong> just updated this task.
                Saving may conflict.
              </span>
              <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => resetFrom(taskDetail)}>
                Load latest
              </button>
            </div>
          )}

          <textarea
            ref={titleRef}
            rows={1}
            className="w-full resize-none overflow-hidden bg-transparent text-[22px] font-semibold leading-tight tracking-tight text-ink outline-none placeholder:text-faint"
            placeholder="Task title"
            maxLength={200}
            value={form.title}
            onChange={setField('title')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) e.preventDefault();
            }}
          />

          <textarea
            ref={descriptionRef}
            rows={4}
            className="mt-3 w-full resize-none overflow-hidden bg-transparent text-[14px] leading-relaxed text-ink/90 outline-none placeholder:text-faint"
            placeholder="Add a description, acceptance criteria, links…"
            maxLength={10000}
            value={form.description}
            onChange={setField('description')}
          />

          {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}

          {!isNew && (
            <section className="mt-8 border-t border-line pt-6">
              <h3 className="mb-4 text-[13px] font-semibold text-ink">
                Activity <span className="font-normal text-faint">· {taskDetail.comments.length} comments</span>
              </h3>

              <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-line">
                <li className="relative flex items-center gap-3 text-[12.5px] text-muted">
                  <span className="relative z-10 flex h-[22px] w-[22px] items-center justify-center rounded-full border border-line bg-surface">
                    <StatusIcon status="BACKLOG" size={11} />
                  </span>
                  Created {relativeTime(taskDetail.createdAt)}
                  {taskDetail.updatedAt && taskDetail.updatedAt !== taskDetail.createdAt && (
                    <span className="text-faint">· updated {relativeTime(taskDetail.updatedAt)}</span>
                  )}
                </li>
                {taskDetail.comments.map((c) => (
                  <li key={c._id} className="relative flex gap-3">
                    <Avatar user={c.author} size="sm" className="relative z-10 ring-4 ring-surface" />
                    <div className="min-w-0 flex-1 rounded-xl border border-line bg-raised px-3.5 py-2.5 shadow-card">
                      <div className="flex items-baseline gap-2 text-[12px]">
                        <span className="font-medium text-ink">{c.author ? c.author.name : 'Former member'}</span>
                        <span className="text-faint">{relativeTime(c.createdAt)}</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-ink/90">{c.body}</p>
                    </div>
                  </li>
                ))}
              </ol>

              <div className="mt-4 flex items-end gap-2 rounded-xl border border-line bg-raised p-2 shadow-card focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/25">
                <textarea
                  rows={1}
                  className="max-h-40 min-h-[32px] flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13.5px] outline-none placeholder:text-faint"
                  placeholder="Leave a comment…"
                  maxLength={5000}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
                      e.preventDefault();
                      submitComment();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-primary h-8 w-8 px-0"
                  onClick={submitComment}
                  disabled={commenting || !comment.trim()}
                  aria-label="Send comment"
                >
                  {commenting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                </button>
              </div>
            </section>
          )}
        </div>

        {/* Properties rail */}
        <aside className="scrollbar-thin space-y-5 border-t border-line bg-sunken/50 px-5 py-6 md:overflow-y-auto md:border-l md:border-t-0">
          <Property label="Status">
            <IconSelect icon={<StatusIcon status={form.status} />} value={form.status} onChange={setField('status')}>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_META[status].title}
                </option>
              ))}
            </IconSelect>
          </Property>

          <Property label="Priority">
            <IconSelect icon={<PriorityIcon priority={form.priority} />} value={form.priority} onChange={setField('priority')}>
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {PRIORITY_META[priority].label}
                </option>
              ))}
            </IconSelect>
          </Property>

          <Property label="Assignee">
            <IconSelect icon={<Avatar user={assignee} size="xs" />} value={form.assigneeId} onChange={setField('assigneeId')}>
              <option value="">Unassigned</option>
              {members.map((member) => (
                <option key={member._id} value={member._id}>
                  {member.name}
                </option>
              ))}
            </IconSelect>
          </Property>

          <Property label="Due date">
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <input type="date" className="input pl-8" value={form.dueDate} onChange={setField('dueDate')} />
            </div>
          </Property>

          <Property label="Labels">
            <div className="relative">
              <Tag className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <input className="input pl-8" placeholder="frontend, bug" value={form.labels} onChange={setField('labels')} />
            </div>
            {labels.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {labels.map((label) => (
                  <span key={label} className="chip border border-line bg-surface text-muted">
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: labelColor(label) }} />
                    {label}
                  </span>
                ))}
              </div>
            )}
          </Property>

          {!isNew && (
            <div className="space-y-1.5 border-t border-line pt-4 text-2xs text-faint">
              <div className="flex justify-between">
                <span>Created</span>
                <span>{relativeTime(taskDetail.createdAt)}</span>
              </div>
              <div className="flex justify-between">
                <span>Updated</span>
                <span>{relativeTime(taskDetail.updatedAt)}</span>
              </div>
              <div className="flex justify-between">
                <span>Version</span>
                <span className="font-mono">{baseVersion}</span>
              </div>
            </div>
          )}
        </aside>
      </div>

      <footer className="flex h-14 shrink-0 items-center gap-2 border-t border-line bg-surface px-4">
        {(dirty || isNew) && (
          <span className="flex items-center gap-1.5 text-2xs text-faint">
            {!isNew && <span className="h-1.5 w-1.5 rounded-full bg-warning" />}
            {isNew ? 'New task' : 'Unsaved changes'}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {!isNew && dirty && (
            <button type="button" className="btn-ghost" onClick={() => resetFrom(taskDetail)}>
              Discard
            </button>
          )}
          {(isNew || !dirty) && (
            <button type="button" className="btn-ghost" onClick={onClose}>
              {isNew ? 'Cancel' : 'Close'}
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={saving || (!isNew && !dirty)}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isNew ? 'Create task' : 'Save'}
            <span className="ml-1 hidden items-center gap-0.5 opacity-60 sm:inline-flex">
              <span className="text-[10px]">{modKey}</span>↵
            </span>
          </button>
        </div>
      </footer>
    </form>
  );
}

export default function TaskModal({ canDelete, members, boardKey }) {
  const openTaskId = useBoardStore((s) => s.openTaskId);
  const closeTask = useBoardStore((s) => s.closeTask);

  useEffect(() => {
    if (!openTaskId) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') closeTask();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openTaskId, closeTask]);

  if (!openTaskId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[2px] animate-fade-in"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeTask();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-full w-full max-w-[880px] animate-slide-in-right flex-col border-l border-line bg-surface shadow-panel">
        <PanelBody
          key={openTaskId}
          isNew={openTaskId === 'new'}
          canDelete={canDelete}
          members={members}
          boardKey={boardKey}
          onClose={closeTask}
        />
      </div>
    </div>
  );
}
