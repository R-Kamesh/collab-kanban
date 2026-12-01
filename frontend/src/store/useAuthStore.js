import { create } from 'zustand';
import { api, configureSession, refreshSession, setAccessToken, apiErrorMessage } from '../api/axiosClient';
import { connectSocket, disconnectSocket, notifyTokenRefreshed } from '../api/socket';
import { useBoardStore } from './useBoardStore';
import { useWorkspaceStore } from './useWorkspaceStore';

let bootstrapPromise = null;

export const useAuthStore = create((set, get) => ({
  user: null,
  // idle -> loading -> authenticated | unauthenticated
  status: 'idle',
  sessionMessage: null,

  /** Restore the session on page load using the HttpOnly refresh cookie. */
  bootstrap() {
    if (!bootstrapPromise) {
      bootstrapPromise = (async () => {
        set({ status: 'loading' });
        try {
          const data = await refreshSession();
          set({ user: data.user, status: 'authenticated' });
          connectSocket();
        } catch (err) {
          setAccessToken(null);
          set({ user: null, status: 'unauthenticated' });
        }
      })();
    }
    return bootstrapPromise;
  },

  async login(email, password) {
    try {
      const { data } = await api.post('/auth/login', { email, password });
      setAccessToken(data.accessToken);
      set({ user: data.user, status: 'authenticated', sessionMessage: null });
      connectSocket();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: apiErrorMessage(err, 'Unable to sign in') };
    }
  },

  async register(name, email, password) {
    try {
      const { data } = await api.post('/auth/register', { name, email, password });
      setAccessToken(data.accessToken);
      set({ user: data.user, status: 'authenticated', sessionMessage: null });
      connectSocket();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: apiErrorMessage(err, 'Unable to create account') };
    }
  },

  async logout() {
    try {
      await api.post('/auth/logout');
    } catch (err) {
      // Even if the server call fails, clear the local session.
    }
    get().clearSession(null);
  },

  /** Called when refresh fails (cookie expired, revoked, or reused). */
  handleSessionExpired() {
    if (get().status !== 'authenticated') return;
    get().clearSession('Your session expired. Please sign in again.');
  },

  clearSession(message) {
    setAccessToken(null);
    useBoardStore.getState().leaveBoard();
    useWorkspaceStore.getState().reset();
    disconnectSocket();
    set({ user: null, status: 'unauthenticated', sessionMessage: message });
  },

  clearSessionMessage() {
    set({ sessionMessage: null });
  },
}));

configureSession({
  onRefreshed: (data) => {
    useAuthStore.setState({ user: data.user });
    notifyTokenRefreshed(data.accessToken);
  },
  onExpired: () => useAuthStore.getState().handleSessionExpired(),
});
