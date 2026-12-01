import { io } from 'socket.io-client';
import { getAccessToken, refreshSession, setSocketId } from './axiosClient';

// Empty = same origin (nginx / Vite proxy forwards /socket.io to the backend).
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL || undefined;
const AUTH_ERROR_CODES = new Set(['TOKEN_EXPIRED', 'TOKEN_INVALID', 'AUTH_REQUIRED']);

let socket = null;
let status = 'disconnected';
let authRetryInFlight = false;
const statusListeners = new Set();

function setStatus(next) {
  status = next;
  statusListeners.forEach((listener) => listener(next));
}

export function getSocketStatus() {
  return status;
}

export function subscribeSocketStatus(listener) {
  statusListeners.add(listener);
  listener(status);
  return () => statusListeners.delete(listener);
}

export function getSocket() {
  return socket;
}

/** Refresh the access token, then reconnect. Guarded so auth failures cannot loop. */
async function reconnectWithFreshToken() {
  if (authRetryInFlight || !socket) return;
  authRetryInFlight = true;
  try {
    await refreshSession();
    if (socket && !socket.connected) socket.connect();
  } catch (err) {
    setStatus('disconnected');
  } finally {
    authRetryInFlight = false;
  }
}

export function connectSocket() {
  // Dev-only design preview (dev/mock.html) supplies an in-memory socket. `import.meta.env.DEV`
  // is false in production builds, so this branch is removed by the bundler.
  if (import.meta.env.DEV && typeof window !== 'undefined' && window.__CK_MOCK_SOCKET__) {
    if (!socket) {
      socket = window.__CK_MOCK_SOCKET__;
      setSocketId(socket.id);
      setStatus('connected');
    }
    return socket;
  }

  if (socket) {
    if (!socket.connected && !socket.active) socket.connect();
    return socket;
  }

  socket = io(SOCKET_URL, {
    autoConnect: false,
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
    // Evaluated on every (re)connection attempt, so it always carries the latest token.
    auth: (cb) => cb({ token: getAccessToken() }),
  });

  socket.on('connect', () => {
    setSocketId(socket.id);
    setStatus('connected');
  });

  socket.on('disconnect', (reason) => {
    setSocketId(null);
    setStatus(reason === 'io client disconnect' ? 'disconnected' : 'reconnecting');
  });

  socket.io.on('reconnect_attempt', () => setStatus('reconnecting'));

  socket.on('connect_error', (err) => {
    const code = err && err.data && err.data.code;
    if (AUTH_ERROR_CODES.has(code)) {
      // Middleware rejections are not retried automatically by socket.io-client.
      reconnectWithFreshToken();
    } else {
      setStatus('reconnecting');
    }
  });

  // Server disconnects us when the access token expires; refresh and come back.
  socket.on('auth:expired', () => {
    reconnectWithFreshToken();
  });

  setStatus('connecting');
  socket.connect();
  return socket;
}

/** Extend the live socket's session after the HTTP layer refreshed the token. */
export function notifyTokenRefreshed(token) {
  if (socket && socket.connected && token) {
    socket.emit('auth:refresh', { token });
  }
}

export function disconnectSocket() {
  if (socket) {
    socket.removeAllListeners();
    socket.io.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  setSocketId(null);
  setStatus('disconnected');
}
