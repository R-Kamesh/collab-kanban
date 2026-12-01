import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, AlertTriangle, ChevronRight, Database, Plus, RefreshCw, Search, X, Zap } from 'lucide-react';
import KanbanBoard from '../components/KanbanBoard';
import TaskModal from '../components/TaskModal';
import ActiveUsersBadge from '../components/ActiveUsersBadge';
import { Avatar, PriorityIcon } from '../components/Glyphs';
import { useBoardStore } from '../store/useBoardStore';
import { useAuthStore } from '../store/useAuthStore';
import { PRIORITIES, PRIORITY_META, STATUSES, isTypingTarget } from '../lib/ui';

/** Surfaces the X-Cache / X-Response-Time-Ms headers from the board fetch. */
function CacheTelemetry({ status, ms }) {
  if (!status) return null;
  const hit = status === 'HIT';
  return (
    <span
      className={`hidden items-center gap-1.5 rounded-full border px-2 py-1 font-mono text-2xs font-medium md:inline-flex ${
        hit ? 'border-success/30 bg-success/[0.08] text-success' : 'border-line bg-sunken text-muted'
      }`}
      title={`Board payload served from ${hit ? 'the Redis cache' : 'MongoDB'} · server time ${ms} ms`}
    >
      {hit ? <Zap className="h-3 w-3" /> : <Database className="h-3 w-3" />}
      {hit ? 'redis' : 'mongo'} · {ms !== null ? `${ms.toFixed(1)}ms` : '—'}
    </span>
  );
}

function BoardSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex h-14 items-center gap-3 border-b border-line px-5">
        <div className="skeleton h-4 w-48" />
        <div className="skeleton ml-auto h-7 w-28 rounded-full" />
      </div>
      <div className="flex gap-3 px-5 py-4">
        {STATUSES.map((status, i) => (
          <div key={status} className="w-[296px] shrink-0 space-y-2">
            <div className="skeleton h-5 w-28" />
            <div className="space-y-2 rounded-xl bg-sunken/70 p-1.5">
              {Array.from({ length: 4 - (i % 3) }).map((_, j) => (
                <div key={j} className="skeleton h-[92px] rounded-[10px]" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CenteredState({ icon, title, body, children }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-sunken">{icon}</span>
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {body && <p className="max-w-sm text-[13px] text-muted">{body}</p>}
      {children && <div className="mt-2 flex gap-2">{children}</div>}
    </div>
  );
}

export default function BoardView() {
  const { boardId } = useParams();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);

  const board = useBoardStore((s) => s.board);
  const workspace = useBoardStore((s) => s.workspace);
  const members = useBoardStore((s) => s.members);
  const loading = useBoardStore((s) => s.loading);
  const error = useBoardStore((s) => s.error);
  const removed = useBoardStore((s) => s.removed);
  const cacheStatus = useBoardStore((s) => s.cacheStatus);
  const responseTimeMs = useBoardStore((s) => s.responseTimeMs);
  const activeUsers = useBoardStore((s) => s.activeUsers);
  const columnTaskIds = useBoardStore((s) => s.columnTaskIds);
  const openTaskId = useBoardStore((s) => s.openTaskId);
  const loadBoard = useBoardStore((s) => s.loadBoard);
  const refreshBoard = useBoardStore((s) => s.refreshBoard);
  const leaveBoard = useBoardStore((s) => s.leaveBoard);
  const openNewTask = useBoardStore((s) => s.openNewTask);

  const [filter, setFilter] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState(null);
  const [priorityFilter, setPriorityFilter] = useState('');
  const searchRef = useRef(null);

  useEffect(() => {
    loadBoard(boardId);
    return () => leaveBoard();
  }, [boardId, loadBoard, leaveBoard]);

  useEffect(() => {
    setFilter('');
    setAssigneeFilter(null);
    setPriorityFilter('');
  }, [boardId]);

  useEffect(() => {
    if (!removed) return undefined;
    const timer = setTimeout(() => navigate('/', { replace: true }), 2500);
    return () => clearTimeout(timer);
  }, [removed, navigate]);

  // Single-key shortcuts: C = new task, / = search.
  useEffect(() => {
    const onKey = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || openTaskId || isTypingTarget(event.target)) return;
      if (event.key === 'c' || event.key === 'C') {
        event.preventDefault();
        openNewTask('BACKLOG');
      } else if (event.key === '/') {
        event.preventDefault();
        searchRef.current && searchRef.current.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openNewTask, openTaskId]);

  const myRole = useMemo(() => {
    const me = members.find((m) => user && m._id === user._id);
    return me ? me.role : null;
  }, [members, user]);

  const counts = useMemo(() => {
    const total = Object.values(columnTaskIds).reduce((sum, ids) => sum + ids.length, 0);
    const done = (columnTaskIds.DONE || []).length;
    return { total, done, pct: total ? Math.round((done / total) * 100) : 0 };
  }, [columnTaskIds]);

  const filtersActive = Boolean(filter || assigneeFilter || priorityFilter);

  if (removed) {
    return (
      <CenteredState
        icon={<AlertTriangle className="h-5 w-5 text-warning" />}
        title={removed === 'deleted' ? 'This board was deleted' : 'You no longer have access to this board'}
        body="Taking you back to the overview…"
      />
    );
  }

  if (loading && !board) return <BoardSkeleton />;

  if (error && !board) {
    return (
      <CenteredState icon={<AlertCircle className="h-5 w-5 text-danger" />} title="Couldn't open this board" body={error}>
        <button type="button" className="btn-secondary" onClick={() => loadBoard(boardId)}>
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </button>
        <Link to="/" className="btn-primary">
          Back to overview
        </Link>
      </CenteredState>
    );
  }

  if (!board) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <nav className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <Link to={workspace ? `/?ws=${workspace._id}` : '/'} className="truncate text-muted hover:text-ink">
            {workspace ? workspace.name : 'Workspace'}
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
          <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: board.color }} />
          <h1 className="truncate font-semibold text-ink">{board.name}</h1>
          <span className="rounded bg-sunken px-1.5 py-0.5 font-mono text-2xs text-faint">{board.key}</span>
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <CacheTelemetry status={cacheStatus} ms={responseTimeMs} />
          <ActiveUsersBadge users={activeUsers} currentUserId={user ? user._id : null} />
          <button type="button" className="btn-icon" onClick={refreshBoard} title="Reload board">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <input
            ref={searchRef}
            className="input h-8 w-56 pl-8 pr-8"
            placeholder="Filter by title, ID, label"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFilter('');
                e.currentTarget.blur();
              }
            }}
          />
          {!filter && <span className="kbd pointer-events-none absolute right-2 top-1/2 -translate-y-1/2">/</span>}
        </div>

        <div className="flex items-center rounded-lg border border-line bg-surface p-0.5 shadow-card">
          {members.slice(0, 7).map((m) => {
            const activeChip = assigneeFilter === m._id;
            return (
              <button
                key={m._id}
                type="button"
                onClick={() => setAssigneeFilter(activeChip ? null : m._id)}
                title={activeChip ? `Showing ${m.name}'s tasks` : `Only ${m.name}'s tasks`}
                className={`rounded-md p-0.5 transition-all ${
                  activeChip ? 'bg-accent/25 ring-1 ring-accent' : assigneeFilter ? 'opacity-35 hover:opacity-80' : 'hover:bg-ink/[0.06]'
                }`}
              >
                <Avatar user={m} size="sm" />
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setAssigneeFilter(assigneeFilter === 'unassigned' ? null : 'unassigned')}
            title="Unassigned tasks"
            className={`rounded-md p-0.5 transition-all ${
              assigneeFilter === 'unassigned' ? 'bg-accent/25 ring-1 ring-accent' : assigneeFilter ? 'opacity-35 hover:opacity-80' : 'hover:bg-ink/[0.06]'
            }`}
          >
            <Avatar user={null} size="sm" />
          </button>
        </div>

        <div className="relative">
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2">
            <PriorityIcon priority={priorityFilter || 'NONE'} size={13} />
          </span>
          <select className="select h-8 w-auto pl-8 text-[13px]" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
            <option value="">Any priority</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_META[p].label}
              </option>
            ))}
          </select>
        </div>

        {filtersActive && (
          <button
            type="button"
            className="btn-ghost h-8 px-2 text-xs"
            onClick={() => {
              setFilter('');
              setAssigneeFilter(null);
              setPriorityFilter('');
            }}
          >
            <X className="h-3.5 w-3.5" /> Clear
          </button>
        )}

        <div className="ml-auto flex items-center gap-4">
          <div className="hidden items-center gap-2.5 sm:flex" title={`${counts.done} of ${counts.total} tasks done`}>
            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-ink/[0.08]">
              <div className="h-full rounded-full bg-success transition-all duration-500" style={{ width: `${counts.pct}%` }} />
            </div>
            <span className="font-mono text-2xs text-muted">
              {counts.done}/{counts.total}
            </span>
          </div>
          <button type="button" className="btn-primary" onClick={() => openNewTask('BACKLOG')}>
            <Plus className="h-4 w-4" /> New task
            <span className="ml-0.5 rounded bg-accent-ink/10 px-1 font-mono text-[10px]">C</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <KanbanBoard filter={filter} assigneeFilter={assigneeFilter} priorityFilter={priorityFilter || null} />
      </div>

      <TaskModal canDelete={myRole === 'ADMIN'} members={members} boardKey={board.key} />
    </div>
  );
}
