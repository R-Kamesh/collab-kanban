import { memo } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlignLeft, CalendarDays, MessageSquare } from 'lucide-react';
import { Avatar, PriorityIcon } from './Glyphs';
import { firstName, formatDueDate, isDueSoon, isOverdue, labelColor } from '../lib/ui';

const RECENT_VERB = {
  moved: 'moved this',
  updated: 'edited this',
  created: 'created this',
  commented: 'commented',
};

function DueChip({ dueDate, status }) {
  if (!dueDate) return null;
  const overdue = isOverdue(dueDate, status);
  const soon = !overdue && isDueSoon(dueDate, status);
  const tone = overdue
    ? 'border-danger/30 bg-danger/[0.08] text-danger'
    : soon
      ? 'border-warning/30 bg-warning/[0.08] text-warning'
      : 'border-line text-muted';
  return (
    <span className={`chip border ${tone}`} title={overdue ? 'Overdue' : soon ? 'Due soon' : 'Due date'}>
      <CalendarDays className="h-3 w-3" />
      {formatDueDate(dueDate)}
    </span>
  );
}

/** Presentational card — also rendered inside the DragOverlay. */
export const TaskCardView = memo(function TaskCardView({
  task,
  boardKey,
  assignee,
  recent = null,
  dragging = false,
  overlay = false,
  onOpen,
}) {
  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onOpen ? () => onOpen(task._id) : undefined}
      className={`group relative cursor-grab select-none rounded-[10px] border bg-raised p-3 text-left transition-[border-color,box-shadow,opacity,transform] duration-150 active:cursor-grabbing ${
        overlay
          ? 'rotate-[1.2deg] scale-[1.02] border-accent/60 shadow-lift'
          : recent
            ? 'animate-pulse-ring border-accent/70 shadow-card'
            : 'border-line shadow-card hover:-translate-y-px hover:border-line-strong hover:shadow-lift'
      } ${dragging ? 'opacity-30' : ''}`}
    >
      {recent && !overlay && (
        <span className="absolute -top-2.5 right-2 z-10 inline-flex animate-pop-in items-center gap-1 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-ink shadow-card">
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: recent.color || 'currentColor' }} />
          {firstName(recent.name)} {RECENT_VERB[recent.kind] || 'changed this'}
        </span>
      )}

      <div className="mb-1.5 flex items-center gap-2">
        <span className="font-mono text-2xs font-medium tracking-tight text-faint">
          {boardKey}-{task.number}
        </span>
        <span className="ml-auto text-faint">
          <PriorityIcon priority={task.priority} size={14} />
        </span>
      </div>

      <p className="line-clamp-3 text-[13.5px] font-medium leading-[1.4] text-ink">{task.title}</p>

      {task.labels && task.labels.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {task.labels.slice(0, 3).map((label) => (
            <span key={label} className="chip border border-line text-muted">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: labelColor(label) }} />
              {label}
            </span>
          ))}
          {task.labels.length > 3 && <span className="chip border border-line text-faint">+{task.labels.length - 3}</span>}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-1.5 text-faint">
        <DueChip dueDate={task.dueDate} status={task.status} />
        {task.commentCount > 0 && (
          <span className="chip text-faint" title={`${task.commentCount} comment${task.commentCount === 1 ? '' : 's'}`}>
            <MessageSquare className="h-3 w-3" />
            {task.commentCount}
          </span>
        )}
        {task.hasDescription && (
          <span className="chip px-1 text-faint" title="Has description">
            <AlignLeft className="h-3 w-3" />
          </span>
        )}
        <span className="ml-auto">
          <Avatar user={assignee} size="sm" />
        </span>
      </div>
    </div>
  );
});

/** Sortable wrapper wiring the card into @dnd-kit. */
function TaskCard({ task, boardKey, assignee, recent, onOpen }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task._id,
    data: { type: 'task', status: task.status },
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-label={`${boardKey}-${task.number}: ${task.title}`}
    >
      <TaskCardView task={task} boardKey={boardKey} assignee={assignee} recent={recent} dragging={isDragging} onOpen={onOpen} />
    </div>
  );
}

export default memo(TaskCard);
