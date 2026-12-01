import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Menu } from 'lucide-react';
import Navbar from './components/Navbar';
import CommandPalette from './components/CommandPalette';
import Toaster from './components/Toaster';
import { LogoMark } from './components/Glyphs';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import BoardView from './pages/BoardView';
import { useAuthStore } from './store/useAuthStore';
import { useWorkspaceStore } from './store/useWorkspaceStore';

function FullScreenLoader() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <LogoMark className="h-10 w-10 animate-pulse" />
      <div className="h-0.5 w-24 overflow-hidden rounded-full bg-ink/10">
        <div className="h-full w-1/2 animate-shimmer bg-accent" />
      </div>
    </div>
  );
}

function AppShell() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const loadWorkspaces = useWorkspaceStore((s) => s.loadWorkspaces);
  const attachRealtime = useWorkspaceStore((s) => s.attachRealtime);

  useEffect(() => {
    loadWorkspaces();
    attachRealtime();
  }, [loadWorkspaces, attachRealtime]);

  useEffect(() => {
    const onKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeMobile = useCallback(() => setMobileNavOpen(false), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);

  return (
    <div className="flex h-full">
      <Navbar onOpenPalette={openPalette} mobileOpen={mobileNavOpen} onCloseMobile={closeMobile} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 items-center gap-2 border-b border-line px-3 lg:hidden">
          <button type="button" className="btn-icon" onClick={() => setMobileNavOpen(true)} aria-label="Open menu">
            <Menu className="h-4 w-4" />
          </button>
          <LogoMark className="h-6 w-6" />
          <span className="text-[13px] font-semibold">collab/kanban</span>
        </div>
        <main className="flex min-h-0 flex-1 flex-col lg:p-2 lg:pl-0">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface lg:rounded-xl lg:border lg:border-line lg:shadow-card">
            <Outlet context={{ openPalette }} />
          </div>
        </main>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <Toaster />
    </div>
  );
}

function ProtectedRoute() {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();

  if (status === 'idle' || status === 'loading') return <FullScreenLoader />;
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return <AppShell />;
}

function PublicOnlyRoute() {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();

  if (status === 'idle' || status === 'loading') return <FullScreenLoader />;
  if (status === 'authenticated') {
    const target = (location.state && location.state.from && location.state.from.pathname) || '/';
    return <Navigate to={target} replace />;
  }
  return <Outlet />;
}

export default function App() {
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  return (
    <Routes>
      <Route element={<PublicOnlyRoute />}>
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
      </Route>
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/boards/:boardId" element={<BoardView />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
