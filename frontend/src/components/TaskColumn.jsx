import { memo, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import TaskCard from './TaskCard';
import { StatusIcon } from './Glyphs';
import { STATUS_META } from '../lib/ui';

function QuickAdd({ onSubmit, onCancel }) {
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const ok = await onSubmit(trimmed);
    setSubmitting(false);
    if (ok) setTitle('');
  };

  return (
    <form onSubmit={submit} className="animate-pop-in rounded-[10px] border border-accent/60 bg-raised p-2 shadow-glow">
      <textarea
        autoFocus
        rows={2}
        maxLength={200}
        className="w-full resize-none bg-transparent px-1 text-[13.5px] font-medium outline-none placeholder:font-normal placeholder:text-faint"
        placeholder="What needs doing?"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) submit(e);
          if (e.key === 'Escape') onCancel();
        }}
        onBlur={() => {
          if (!title.trim()) onCancel();
        }}
      />
      <div className="mt-1 flex items-center justify-between">
        <span className="text-2xs text-faint">
          <span className="kbd">↵</span> to add · <span className="kbd">Esc</span> to cancel
        </span>
        <button type="submit" className="btn-primary h-7 px-2.5 text-xs" disabled={submitting || !title.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

function TaskColumn({ status, title, taskIds, tasks, membersById, boardKey, totalCount, recentChanges, onOpenTask, onQuickAdd }) {
  const { setNodeRef, isOver } = useDroppable({ id: status, data: { type: 'column', status } });
  const [adding, setAdding] = useState(false);
  const meta = STATUS_META[status] || STATUS_META.BACKLOG;
  const filtered = totalCount !== taskIds.length;

  return (
    <section className="flex h-full w-[296px] shrink-0 flex-col">
      <header className="group/col flex h-10 items-center gap-2 px-1.5">
        <StatusIcon status={status} size={15} />
        <h2 className="text-[13px] font-semibold text-ink">{title || meta.title}</h2>
        <span className="font-mono text-2xs text-faint">{filtered ? `${taskIds.length}/${totalCount}` : taskIds.length}</span>
        <button
          type="button"
          className="btn-icon ml-auto h-7 w-7 opacity-60 group-hover/col:opacity-100"
          onClick={() => setAdding(true)}
          title={`Add to ${title || meta.title}`}
        >
          <Plus className="h-4 w-4" />
        </button>
      </header>

      <div
        ref={setNodeRef}
        className={`scrollbar-thin flex min-h-[140px] flex-1 flex-col gap-2 overflow-y-auto rounded-xl p-1.5 pb-6 pt-3 transition-colors duration-150 ${
          isOver ? 'bg-accent/[0.09] ring-1 ring-inset ring-accent/40' : 'bg-sunken/70'
        }`}
      >
        {adding && <QuickAdd onCancel={() => setAdding(false)} onSubmit={(taskTitle) => onQuickAdd(status, taskTitle)} />}

        <SortableContext id={status} items={taskIds} strategy={verticalListSortingStrategy}>
          {taskIds.map((id) => {
            const task = tasks[id];
            if (!task) return null;
            return (
              <TaskCard
                key={id}
                task={task}
                boardKey={boardKey}
                assignee={task.assigneeId ? membersById[task.assigneeId] : null}
                recent={recentChanges[id] || null}
                onOpen={onOpenTask}
              />
            );
          })}
        </SortableContext>

        {taskIds.length === 0 && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-line-strong/70 py-10 text-[12px] text-faint transition-colors hover:border-accent/60 hover:text-muted"
          >
            <StatusIcon status={status} size={18} className="opacity-60" />
            {filtered ? 'No matching tasks' : 'Drop a card here or add one'}
          </button>
        )}
      </div>
    </section>
  );
}

export default memo(TaskColumn);
