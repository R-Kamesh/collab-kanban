/**
 * Design preview entry: the real <App /> running against an in-memory mock backend.
 *   npm run dev  →  http://localhost:5173/dev/mock.html
 * Optional query params:  ?path=/boards/b-roadmap   ?view=login   ?theme=dark|light
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '../src/index.css';
import { useThemeStore } from '../src/lib/theme';
import { useAuthStore } from '../src/store/useAuthStore';
import App from '../src/App';
import { DEMO_USER, installMockBackend } from './mockServer';

installMockBackend();

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme');
if (theme === 'dark' || theme === 'light') useThemeStore.getState().setPreference(theme);

const showLogin = params.get('view') === 'login' || params.get('view') === 'register';
useAuthStore.setState({
  user: showLogin ? null : DEMO_USER,
  status: showLogin ? 'unauthenticated' : 'authenticated',
  bootstrap: async () => {},
  // In the preview, "signing in" just restores the demo user.
  login: async () => {
    useAuthStore.setState({ user: DEMO_USER, status: 'authenticated' });
    return { ok: true };
  },
  register: async () => {
    useAuthStore.setState({ user: DEMO_USER, status: 'authenticated' });
    return { ok: true };
  },
});

const initialPath = showLogin ? `/${params.get('view')}` : params.get('path') || '/';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <MemoryRouter initialEntries={[initialPath]}>
      <App />
    </MemoryRouter>
  </React.StrictMode>
);
