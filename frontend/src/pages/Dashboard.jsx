import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Crown, FolderKanban, Loader2, LogOut as LeaveIcon, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { apiErrorMessage } from '../api/axiosClient';
import { useAuthStore } from '../store/useAuthStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Avatar, StatusIcon } from '../components/Glyphs';
import { STATUSES, STATUS_META, firstName, greeting } from '../lib/ui';

const BOARD_COLORS = ['#c5f53e', '#60a5fa', '#f5a524', '#f472b6', '#9b7bf7', '#2dd4bf', '#fb7a3c', '#3dd68c'];

function RoleBadge({ role }) {
  return role === 'ADMIN' ? (
    <span className="chip border border-accent/40 bg-accent/15 text-accent-text">Admin</span>
  ) : (
    <span className="chip border border-line bg-sunken text-muted">Member</span>
  );
}

function StatTile({ label, value, sub, children }) {
  return (
    <div className="panel p-4">
      <p className="text-2xs font-medium uppercase tracking-[0.08em] text-faint">{label}</p>
      <p className="mt-2 text-[26px] font-semibold leading-none tracking-tight tabular-nums">{value}</p>
      {sub && <p className="mt-1.5 text-[12px] text-muted">{sub}</p>}
      {children}
    </div>
  );
}

function StatusBar({ counts, total, className = 'h-1.5' }) {
  if (!total) return <div className={`${className} rounded-full bg-ink/[0.07]`} />;
  return (
    <div className={`flex ${className} gap-0.5 overflow-hidden rounded-full`}>
      {STATUSES.map((status) =>
        counts[status] ? (
          <span
            key={status}
            className="h-full first:rounded-l-full last:rounded-r-full"
            style={{ width: `${(counts[status] / total) * 100}%`, backgroundColor: STATUS_META[status].color }}
            title={`${STATUS_META[status].title}: ${counts[status]}`}
          />
        ) : null
      )}
    </div>
  );
}

function BoardCard({ board, isAdmin, onDelete }) {
  const counts = board.statusCounts || { DONE: board.doneCount, BACKLOG: board.taskCount - board.doneCount };
  const open = board.taskCount - board.doneCount;
  return (
    <div className="group panel relative flex flex-col overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-lift">
      <Link to={`/boards/${board._id}`} className="flex flex-1 flex-col p-4">
        <div className="flex items-start gap-3">
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-[11px] font-semibold text-[#0a0a0b]"
            style={{ backgroundColor: board.color }}
          >
            {board.key}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[14px] font-semibold text-ink">{board.name}</h3>
            <p className="mt-0.5 line-clamp-2 min-h-[2.4em] text-[12.5px] leading-snug text-muted">
              {board.description || 'No description'}
            </p>
          </div>
          <ArrowUpRight className="h-4 w-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
        </div>

        <div className="mt-5">
          <StatusBar counts={counts} total={board.taskCount} />
          <div className="mt-2.5 flex items-center gap-3 text-2xs text-muted">
            {STATUSES.map((status) => (
              <span key={status} className="inline-flex items-center gap-1">
                <StatusIcon status={status} size={11} />
                <span className="tabular-nums">{counts[status] || 0}</span>
              </span>
            ))}
            <span className="ml-auto font-medium text-ink">{open} open</span>
          </div>
        </div>
      </Link>
      {isAdmin && (
        <button
          type="button"
          className="btn-icon absolute right-9 top-3 h-7 w-7 opacity-0 hover:text-danger group-hover:opacity-100"
          onClick={() => onDelete(board)}
          title="Delete board"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function CreateBoardCard({ workspaceId, autoOpen, onDone }) {
  const createBoard = useWorkspaceStore((s) => s.createBoard);
  const [open, setOpen] = useState(autoOpen);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState(BOARD_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (autoOpen) setOpen(true);
  }, [autoOpen]);

  const close = () => {
    setOpen(false);
    setError(null);
    onDone();
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createBoard(workspaceId, { name: name.trim(), description: description.trim(), color });
      setName('');
      setDescription('');
      close();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-[172px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong text-[13px] font-medium text-muted transition-colors hover:border-accent hover:bg-accent/[0.05] hover:text-ink"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sunken">
          <Plus className="h-4 w-4" />
        </span>
        New board
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="panel animate-pop-in space-y-3 border-accent/60 p-4 shadow-glow">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-semibold">New board</span>
        <button type="button" className="btn-icon h-6 w-6" onClick={close} aria-label="Cancel">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <input autoFocus className="input" placeholder="Board name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      <input className="input" placeholder="What is it for? (optional)" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="flex items-center gap-1.5">
        {BOARD_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setColor(c)}
            className={`h-5 w-5 rounded-md transition-transform ${color === c ? 'scale-110 ring-2 ring-ink ring-offset-2 ring-offset-surface' : 'hover:scale-110'}`}
            style={{ backgroundColor: c }}
            aria-label={`Color ${c}`}
          />
        ))}
        <button type="submit" className="btn-primary ml-auto h-7 px-3 text-xs" disabled={busy || !name.trim()}>
          {busy && <Loader2 className="h-3 w-3 animate-spin" />} Create
        </button>
      </div>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </form>
  );
}

function CreateWorkspaceCard({ onDone, standalone = false }) {
  const createWorkspace = useWorkspaceStore((s) => s.createWorkspace);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createWorkspace(name.trim());
      onDone();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`panel animate-pop-in p-5 ${standalone ? 'mx-auto max-w-md' : ''}`}>
      <p className="text-[15px] font-semibold">Create a workspace</p>
      <p className="mt-1 text-[13px] text-muted">A workspace holds boards and the people who work on them. You'll be its admin.</p>
      <div className="mt-4 flex gap-2">
        <input autoFocus className="input" placeholder="e.g. Acme Product" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn-primary h-9" disabled={busy || !name.trim()}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Create
        </button>
      </div>
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
      {!standalone && (
        <button type="button" className="btn-ghost mt-2 h-7 px-2 text-xs" onClick={onDone}>
          Cancel
        </button>
      )}
    </form>
  );
}

function MembersPanel({ workspace, currentUserId }) {
  const inviteMember = useWorkspaceStore((s) => s.inviteMember);
  const changeRole = useWorkspaceStore((s) => s.changeRole);
  const removeMember = useWorkspaceStore((s) => s.removeMember);
  const isAdmin = workspace.role === 'ADMIN';
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const run = async (fn, success) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (success) setNotice(success);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const invite = (event) => {
    event.preventDefault();
    const target = email.trim();
    if (!target) return;
    run(async () => {
      await inviteMember(workspace._id, target, role);
      setEmail('');
    }, `${target} was added to ${workspace.name}.`);
  };

  const remove = (member) => {
    const self = member._id === currentUserId;
    // eslint-disable-next-line no-alert
    if (!window.confirm(self ? `Leave ${workspace.name}?` : `Remove ${member.name} from ${workspace.name}?`)) return;
    run(() => removeMember(workspace._id, member._id, { self }));
  };

  return (
    <section className="panel overflow-hidden">
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="text-[13px] font-semibold">Members</h2>
        <span className="font-mono text-2xs text-faint">{workspace.members.length}</span>
      </header>
      <ul className="divide-y divide-line">
        {workspace.members.map((member) => {
          const isOwner = member._id === String(workspace.owner);
          const isSelf = member._id === currentUserId;
          return (
            <li key={member._id} className="group flex items-center gap-3 px-4 py-2.5">
              <Avatar user={member} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 truncate text-[13px] font-medium">
                  {member.name}
                  {isSelf && <span className="text-2xs font-normal text-faint">you</span>}
                  {isOwner && <Crown className="h-3 w-3 text-warning" aria-label="Owner" />}
                </div>
                <div className="truncate text-2xs text-faint">{member.email}</div>
              </div>
              {isAdmin && !isOwner ? (
                <select
                  className="h-7 cursor-pointer rounded-md border border-line bg-surface px-1.5 text-2xs font-medium text-muted outline-none hover:border-line-strong"
                  value={member.role}
                  disabled={busy}
                  onChange={(e) => run(() => changeRole(workspace._id, member._id, e.target.value))}
                >
                  <option value="ADMIN">Admin</option>
                  <option value="MEMBER">Member</option>
                </select>
              ) : (
                <RoleBadge role={member.role} />
              )}
              {!isOwner && (isAdmin || isSelf) && (
                <button
                  type="button"
                  className="btn-icon h-7 w-7 opacity-0 hover:text-danger group-hover:opacity-100"
                  disabled={busy}
                  onClick={() => remove(member)}
                  title={isSelf ? 'Leave workspace' : 'Remove member'}
                >
                  {isSelf ? <LeaveIcon className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {isAdmin && (
        <form onSubmit={invite} className="space-y-2 border-t border-line bg-sunken/40 p-4">
          <span className="label">Invite a teammate</span>
          <input type="email" className="input" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <div className="flex gap-2">
            <select className="select w-28" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="MEMBER">Member</option>
              <option value="ADMIN">Admin</option>
            </select>
            <button type="submit" className="btn-primary h-9 flex-1" disabled={busy || !email.trim()}>
              <UserPlus className="h-4 w-4" /> Invite
            </button>
          </div>
          <p className="text-2xs text-faint">They need an account first — invites add existing users instantly.</p>
        </form>
      )}
      {(error || notice) && (
        <p className={`border-t border-line px-4 py-2 text-[12px] ${error ? 'text-danger' : 'text-success'}`}>{error || notice}</p>
      )}
    </section>
  );
}

export default function Dashboard() {
  const user = useAuthStore((s) => s.user);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const listStatus = useWorkspaceStore((s) => s.listStatus);
  const listError = useWorkspaceStore((s) => s.listError);
  const details = useWorkspaceStore((s) => s.details);
  const detailErrors = useWorkspaceStore((s) => s.detailErrors);
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const setCurrentWorkspace = useWorkspaceStore((s) => s.setCurrentWorkspace);
  const loadWorkspace = useWorkspaceStore((s) => s.loadWorkspace);
  const deleteBoard = useWorkspaceStore((s) => s.deleteBoard);
  const deleteWorkspace = useWorkspaceStore((s) => s.deleteWorkspace);
  const [searchParams, setSearchParams] = useSearchParams();
  const [actionError, setActionError] = useState(null);

  const requested = searchParams.get('ws');
  const create = searchParams.get('create');

  // ?ws= in the URL wins; otherwise the last-used workspace; otherwise the first one.
  useEffect(() => {
    if (requested && workspaces.some((w) => w._id === requested)) setCurrentWorkspace(requested);
  }, [requested, workspaces, setCurrentWorkspace]);

  const selectedId =
    (requested && workspaces.some((w) => w._id === requested) && requested) ||
    (currentWorkspaceId && workspaces.some((w) => w._id === currentWorkspaceId) && currentWorkspaceId) ||
    (workspaces[0] && workspaces[0]._id) ||
    null;

  useEffect(() => {
    if (selectedId && !details[selectedId]) loadWorkspace(selectedId);
  }, [selectedId, details, loadWorkspace]);

  const detail = selectedId ? details[selectedId] : null;
  const ws = detail ? detail.workspace : null;
  const boards = detail ? detail.boards : [];
  const isAdmin = ws && ws.role === 'ADMIN';
  const isOwner = ws && user && String(ws.owner) === user._id;

  const totals = useMemo(() => {
    const counts = { BACKLOG: 0, IN_PROGRESS: 0, IN_REVIEW: 0, DONE: 0 };
    let total = 0;
    boards.forEach((b) => {
      total += b.taskCount;
      STATUSES.forEach((s) => {
        counts[s] += (b.statusCounts && b.statusCounts[s]) || 0;
      });
    });
    return { counts, total, open: total - counts.DONE, pct: total ? Math.round((counts.DONE / total) * 100) : 0 };
  }, [boards]);

  const clearCreate = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('create');
    setSearchParams(next, { replace: true });
  };

  const handleDeleteBoard = async (board) => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Delete "${board.name}" and its ${board.taskCount} tasks? This cannot be undone.`)) return;
    setActionError(null);
    try {
      await deleteBoard(selectedId, board._id);
    } catch (err) {
      setActionError(apiErrorMessage(err));
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!ws) return;
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Delete "${ws.name}" with all boards and tasks? This cannot be undone.`)) return;
    setActionError(null);
    try {
      await deleteWorkspace(ws._id);
      setSearchParams({});
    } catch (err) {
      setActionError(apiErrorMessage(err));
    }
  };

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  if (listStatus === 'loading' || listStatus === 'idle') {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6 p-8">
        <div className="skeleton h-8 w-72" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-[104px] rounded-xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[172px] rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="scrollbar-thin flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-6 py-8 md:px-10">
        <header className="flex flex-wrap items-end gap-4">
          <div>
            <p className="text-[12.5px] text-faint">{today}</p>
            <h1 className="mt-1 text-[26px] font-semibold tracking-tight">
              {greeting()}, {firstName(user ? user.name : '')}
            </h1>
          </div>
          {ws && (
            <div className="ml-auto flex items-center gap-2 rounded-full border border-line bg-surface py-1 pl-1 pr-3 shadow-card">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-[11px] font-semibold text-canvas">
                {ws.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="text-[13px] font-medium">{ws.name}</span>
              <RoleBadge role={ws.role} />
            </div>
          )}
        </header>

        {listError && <div className="mt-6 rounded-lg border border-danger/30 bg-danger/[0.07] px-3 py-2 text-[13px] text-danger">{listError}</div>}
        {actionError && <div className="mt-6 rounded-lg border border-danger/30 bg-danger/[0.07] px-3 py-2 text-[13px] text-danger">{actionError}</div>}

        {(create === 'workspace' || (listStatus === 'ready' && workspaces.length === 0)) && (
          <div className="mt-8">
            <CreateWorkspaceCard standalone={workspaces.length === 0} onDone={clearCreate} />
          </div>
        )}

        {selectedId && !detail && detailErrors[selectedId] && (
          <div className="mt-6 rounded-lg border border-danger/30 bg-danger/[0.07] px-3 py-2 text-[13px] text-danger">{detailErrors[selectedId]}</div>
        )}

        {selectedId && !detail && !detailErrors[selectedId] && (
          <div className="mt-8 flex justify-center text-faint">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}

        {ws && (
          <>
            <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Boards" value={boards.length} sub={boards.length === 1 ? '1 active board' : `${boards.length} active boards`} />
              <StatTile label="Open tasks" value={totals.open} sub={`${totals.counts.IN_PROGRESS} in progress · ${totals.counts.IN_REVIEW} in review`} />
              <StatTile label="Completed" value={`${totals.pct}%`} sub={`${totals.counts.DONE} of ${totals.total} tasks`}>
                <StatusBar counts={totals.counts} total={totals.total} className="mt-3 h-1" />
              </StatTile>
              <StatTile label="Team" value={ws.members.length}>
                <div className="mt-2.5 flex -space-x-1.5">
                  {ws.members.slice(0, 6).map((m) => (
                    <Avatar key={m._id} user={m} size="sm" className="ring-2 ring-surface" />
                  ))}
                </div>
              </StatTile>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
              <section>
                <div className="mb-3 flex items-center gap-2">
                  <FolderKanban className="h-4 w-4 text-faint" />
                  <h2 className="text-[14px] font-semibold">Boards</h2>
                  <span className="font-mono text-2xs text-faint">{boards.length}</span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {boards.map((board) => (
                    <BoardCard key={board._id} board={board} isAdmin={isAdmin} onDelete={handleDeleteBoard} />
                  ))}
                  {isAdmin && <CreateBoardCard workspaceId={ws._id} autoOpen={create === 'board'} onDone={clearCreate} />}
                </div>
                {!isAdmin && boards.length === 0 && (
                  <div className="panel flex flex-col items-center gap-2 p-10 text-center">
                    <FolderKanban className="h-6 w-6 text-faint" />
                    <p className="text-[13px] text-muted">No boards yet. Ask a workspace admin to create one.</p>
                  </div>
                )}
              </section>

              <div className="space-y-4">
                <MembersPanel workspace={ws} currentUserId={user ? user._id : null} />
                {isOwner && (
                  <button type="button" className="btn-ghost h-8 w-full justify-start text-xs hover:bg-danger/[0.07] hover:text-danger" onClick={handleDeleteWorkspace}>
                    <Trash2 className="h-3.5 w-3.5" /> Delete this workspace
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
