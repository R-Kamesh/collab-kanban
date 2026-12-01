import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Check, ChevronsUpDown, Home, LogOut, Monitor, Moon, Plus, Search, Sun, X } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useThemeStore } from '../lib/theme';
import { subscribeSocketStatus } from '../api/socket';
import { Avatar, LogoMark } from './Glyphs';
import { modKey } from '../lib/ui';

const CONNECTION = {
  connected: { label: 'Live', dot: 'bg-success', text: 'text-success' },
  connecting: { label: 'Connecting', dot: 'bg-warning animate-pulse', text: 'text-warning' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-warning animate-pulse', text: 'text-warning' },
  disconnected: { label: 'Offline', dot: 'bg-faint', text: 'text-faint' },
};

function ConnectionStatus() {
  const [status, setStatus] = useState('disconnected');
  useEffect(() => subscribeSocketStatus(setStatus), []);
  const meta = CONNECTION[status] || CONNECTION.disconnected;
  return (
    <span className={`inline-flex items-center gap-1.5 text-2xs font-medium ${meta.text}`} title="Real-time connection">
      <span className="relative flex h-1.5 w-1.5">
        {status === 'connected' && <span className="absolute inset-0 animate-ping rounded-full bg-success/60" />}
        <span className={`relative h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      </span>
      {meta.label}
    </span>
  );
}

function ThemeSwitch() {
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const options = [
    { value: 'light', Icon: Sun, label: 'Light' },
    { value: 'system', Icon: Monitor, label: 'System' },
    { value: 'dark', Icon: Moon, label: 'Dark' },
  ];
  return (
    <div className="inline-flex rounded-lg border border-line bg-sunken p-0.5" role="radiogroup" aria-label="Theme">
      {options.map(({ value, Icon, label }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={preference === value}
          title={label}
          onClick={() => setPreference(value)}
          className={`flex h-6 w-7 items-center justify-center rounded-md transition-colors ${
            preference === value ? 'bg-surface text-ink shadow-card' : 'text-faint hover:text-ink'
          }`}
        >
          <Icon className="h-3.5 w-3.5" />
        </button>
      ))}
    </div>
  );
}

function WorkspaceSwitcher({ workspaces, current, onSelect, onCreate }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-ink/[0.05]"
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-ink/80 to-ink text-[11px] font-semibold text-canvas">
          {current ? current.name.slice(0, 1).toUpperCase() : '·'}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold">{current ? current.name : 'No workspace'}</span>
          {current && (
            <span className="block text-2xs text-faint">
              {current.role === 'ADMIN' ? 'Admin' : 'Member'} · {current.memberCount} member{current.memberCount === 1 ? '' : 's'}
            </span>
          )}
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 text-faint" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1 animate-pop-in rounded-xl border border-line bg-raised p-1 shadow-lift">
          <p className="px-2 pb-1 pt-1.5 text-2xs font-medium uppercase tracking-[0.08em] text-faint">Workspaces</p>
          {workspaces.map((w) => (
            <button
              key={w._id}
              type="button"
              onClick={() => {
                onSelect(w._id);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-ink/[0.05]"
            >
              <span className="flex h-5 w-5 items-center justify-center rounded bg-ink/10 text-[10px] font-semibold">
                {w.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="flex-1 truncate">{w.name}</span>
              {current && w._id === current._id && <Check className="h-3.5 w-3.5 text-accent-text" />}
            </button>
          ))}
          <div className="divider my-1" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreate();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-ink/[0.05] hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" /> New workspace
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Application sidebar (kept as Navbar.jsx to match the project structure).
 */
export default function Navbar({ onOpenPalette, mobileOpen = false, onCloseMobile = () => {} }) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const details = useWorkspaceStore((s) => s.details);
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const setCurrentWorkspace = useWorkspaceStore((s) => s.setCurrentWorkspace);
  const navigate = useNavigate();
  const location = useLocation();

  const resolvedId =
    currentWorkspaceId && workspaces.some((w) => w._id === currentWorkspaceId)
      ? currentWorkspaceId
      : workspaces[0]
        ? workspaces[0]._id
        : null;
  const current = workspaces.find((w) => w._id === resolvedId) || null;
  const detail = resolvedId ? details[resolvedId] : null;
  const boards = detail ? detail.boards : [];
  const isAdmin = current && current.role === 'ADMIN';

  useEffect(() => {
    onCloseMobile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search]);

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] lg:hidden" onClick={onCloseMobile} />}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[248px] flex-col border-r border-line bg-surface/95 backdrop-blur transition-transform duration-200 lg:static lg:z-0 lg:translate-x-0 lg:bg-transparent lg:backdrop-blur-0 ${
          mobileOpen ? 'translate-x-0 shadow-lift' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center gap-2.5 px-4">
          <Link to="/" className="flex items-center gap-2.5">
            <LogoMark className="h-7 w-7" />
            <span className="text-[14px] font-semibold tracking-tight">
              collab<span className="text-faint">/</span>kanban
            </span>
          </Link>
          <button type="button" className="btn-icon ml-auto lg:hidden" onClick={onCloseMobile} aria-label="Close menu">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-3">
          <button
            type="button"
            onClick={onOpenPalette}
            className="flex h-8 w-full items-center gap-2 rounded-lg border border-line bg-sunken/60 px-2.5 text-[13px] text-faint transition-colors hover:border-line-strong hover:text-muted"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="flex-1 truncate text-left">Search…</span>
            <span className="kbd">{modKey}</span>
            <span className="kbd">K</span>
          </button>
        </div>

        <nav className="mt-3 px-3">
          <NavLink
            to={resolvedId ? `/?ws=${resolvedId}` : '/'}
            end
            className={({ isActive }) =>
              `flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors ${
                isActive && location.pathname === '/' ? 'bg-ink/[0.07] text-ink' : 'text-muted hover:bg-ink/[0.05] hover:text-ink'
              }`
            }
          >
            <Home className="h-4 w-4" /> Overview
          </NavLink>
        </nav>

        <div className="mt-4 px-3">
          <WorkspaceSwitcher
            workspaces={workspaces}
            current={current}
            onSelect={(id) => {
              setCurrentWorkspace(id);
              navigate(`/?ws=${id}`);
            }}
            onCreate={() => navigate('/?create=workspace')}
          />
        </div>

        <div className="mt-3 flex items-center justify-between px-5">
          <span className="text-2xs font-medium uppercase tracking-[0.08em] text-faint">Boards</span>
          {isAdmin && (
            <button
              type="button"
              className="rounded p-0.5 text-faint hover:bg-ink/[0.06] hover:text-ink"
              title="New board"
              onClick={() => navigate(`/?ws=${resolvedId}&create=board`)}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="scrollbar-thin mt-1 flex-1 overflow-y-auto px-3 pb-3">
          {!detail && current && (
            <div className="space-y-1.5 px-2 pt-1">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton h-6" />
              ))}
            </div>
          )}
          {detail && boards.length === 0 && <p className="px-2 py-2 text-[12px] text-faint">No boards yet.</p>}
          {boards.map((board) => (
            <NavLink
              key={board._id}
              to={`/boards/${board._id}`}
              className={({ isActive }) =>
                `group flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] transition-colors ${
                  isActive ? 'bg-ink/[0.07] font-medium text-ink' : 'text-muted hover:bg-ink/[0.05] hover:text-ink'
                }`
              }
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: board.color }} />
              <span className="flex-1 truncate">{board.name}</span>
              <span className="font-mono text-2xs text-faint">{board.taskCount - board.doneCount}</span>
            </NavLink>
          ))}
        </div>

        <div className="border-t border-line p-3">
          <div className="mb-3 flex items-center justify-between px-1">
            <ConnectionStatus />
            <ThemeSwitch />
          </div>
          {user && (
            <div className="flex items-center gap-2.5 rounded-lg px-1 py-1">
              <Avatar user={user} size="md" />
              <div className="min-w-0 flex-1 leading-tight">
                <div className="truncate text-[13px] font-medium">{user.name}</div>
                <div className="truncate text-2xs text-faint">{user.email}</div>
              </div>
              <button type="button" className="btn-icon h-7 w-7" onClick={handleLogout} title="Sign out">
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
