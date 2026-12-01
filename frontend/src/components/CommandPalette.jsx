import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft, LayoutGrid, LogOut, Moon, Plus, Search, Sun } from 'lucide-react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useBoardStore } from '../store/useBoardStore';
import { useAuthStore } from '../store/useAuthStore';
import { useThemeStore } from '../lib/theme';
import { StatusIcon } from './Glyphs';

const MAX_TASK_RESULTS = 8;

function matches(item, tokens) {
  if (tokens.length === 0) return true;
  const haystack = `${item.label} ${item.keywords || ''}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * ⌘K / Ctrl+K palette: jump to boards and tasks, create issues, switch theme, sign out.
 */
export default function CommandPalette({ open, onClose }) {
  const navigate = useNavigate();
  const details = useWorkspaceStore((s) => s.details);
  const tasks = useBoardStore((s) => s.tasks);
  const board = useBoardStore((s) => s.board);
  const openTask = useBoardStore((s) => s.openTask);
  const openNewTask = useBoardStore((s) => s.openNewTask);
  const logout = useAuthStore((s) => s.logout);
  const resolvedTheme = useThemeStore((s) => s.resolved);
  const toggleTheme = useThemeStore((s) => s.toggle);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      requestAnimationFrame(() => inputRef.current && inputRef.current.focus());
    }
  }, [open]);

  const items = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    const result = [];

    const actions = [];
    if (board) {
      actions.push({
        id: 'new-task',
        group: 'Actions',
        label: `New task in ${board.name}`,
        keywords: 'create issue add',
        icon: <Plus className="h-4 w-4" />,
        shortcut: 'C',
        run: () => openNewTask('BACKLOG'),
      });
    }
    actions.push(
      {
        id: 'overview',
        group: 'Actions',
        label: 'Go to overview',
        keywords: 'home dashboard workspaces',
        icon: <LayoutGrid className="h-4 w-4" />,
        run: () => navigate('/'),
      },
      {
        id: 'theme',
        group: 'Actions',
        label: resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        keywords: 'theme dark light mode appearance',
        icon: resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
        run: toggleTheme,
      },
      {
        id: 'logout',
        group: 'Actions',
        label: 'Sign out',
        keywords: 'logout log out exit',
        icon: <LogOut className="h-4 w-4" />,
        run: async () => {
          await logout();
          navigate('/login', { replace: true });
        },
      }
    );

    const boards = Object.values(details).flatMap((d) =>
      d.boards.map((b) => ({
        id: `board-${b._id}`,
        group: 'Boards',
        label: b.name,
        keywords: `${b.key} ${d.workspace.name}`,
        meta: d.workspace.name,
        icon: <span className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: b.color }} />,
        run: () => navigate(`/boards/${b._id}`),
      }))
    );

    const taskItems =
      board && tokens.length > 0
        ? Object.values(tasks)
            .map((t) => ({
              id: `task-${t._id}`,
              group: `Tasks · ${board.name}`,
              label: t.title,
              keywords: `${board.key}-${t.number} ${(t.labels || []).join(' ')} ${t.status}`,
              meta: `${board.key}-${t.number}`,
              icon: <StatusIcon status={t.status} />,
              run: () => openTask(t._id),
            }))
            .filter((item) => matches(item, tokens))
            .slice(0, MAX_TASK_RESULTS)
        : [];

    result.push(...taskItems);
    result.push(...boards.filter((item) => matches(item, tokens)));
    result.push(...actions.filter((item) => matches(item, tokens)));
    return result;
  }, [query, board, tasks, details, resolvedTheme, navigate, openNewTask, openTask, toggleTheme, logout]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current && listRef.current.querySelector(`[data-index="${active}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const run = (item) => {
    onClose();
    item.run();
  };

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(items.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (items[active]) run(items[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup = null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/30 p-4 pt-[14vh] backdrop-blur-[3px] animate-fade-in"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl animate-slide-up overflow-hidden rounded-2xl border border-line bg-raised shadow-lift" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="h-4 w-4 text-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={board ? `Search ${board.name}, boards and actions…` : 'Search boards and actions…'}
            className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
          />
          <span className="kbd">Esc</span>
        </div>

        <div ref={listRef} className="scrollbar-thin max-h-[52vh] overflow-y-auto p-1.5">
          {items.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-faint">No results for “{query}”</p>}
          {items.map((item, index) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <div key={item.id}>
                {header && <p className="px-2.5 pb-1 pt-2.5 text-2xs font-medium uppercase tracking-[0.08em] text-faint">{header}</p>}
                <button
                  type="button"
                  data-index={index}
                  onMouseMove={() => setActive(index)}
                  onClick={() => run(item)}
                  className={`flex h-10 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[13.5px] ${
                    index === active ? 'bg-ink/[0.07] text-ink' : 'text-muted'
                  }`}
                >
                  <span className="flex h-5 w-5 items-center justify-center text-faint">{item.icon}</span>
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.meta && <span className="font-mono text-2xs text-faint">{item.meta}</span>}
                  {item.shortcut && <span className="kbd">{item.shortcut}</span>}
                  {index === active && <CornerDownLeft className="h-3.5 w-3.5 text-faint" />}
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-2xs text-faint">
          <span className="flex items-center gap-1">
            <span className="kbd">↑</span>
            <span className="kbd">↓</span> navigate
          </span>
          <span className="flex items-center gap-1">
            <span className="kbd">↵</span> open
          </span>
          <span className="ml-auto">Real-time workspace</span>
        </div>
      </div>
    </div>
  );
}
