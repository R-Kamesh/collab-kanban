import axios from 'axios';

const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

/* ------------------------- In-memory session state ------------------------- */
// The access token lives only in memory (never localStorage) to limit XSS blast radius.
// The refresh token is an HttpOnly cookie the browser sends to /api/auth/* automatically.

let accessToken = null;
let socketId = null;
let sessionHandlers = {
  onRefreshed: () => {},
  onExpired: () => {},
};

export function getAccessToken() {
  return accessToken;
}

export function setAccessToken(token) {
  accessToken = token || null;
  scheduleProactiveRefresh();
}

/* ---------------------------- Proactive refresh ---------------------------- */
// Renew the access token shortly before it expires. Without this, the first request after
// 15 minutes fails with 401 (then retries), and the server drops the live socket at expiry,
// which makes presence avatars flicker. With it, the socket is extended in place.
const REFRESH_LEAD_MS = 60 * 1000;
const MIN_REFRESH_DELAY_MS = 5 * 1000;
const RETRY_AFTER_NETWORK_ERROR_MS = 30 * 1000;
let proactiveTimer = null;

function tokenExpiryMs(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload));
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch (err) {
    return null; // not a JWT (e.g. the design-preview mock): nothing to schedule
  }
}

function scheduleProactiveRefresh(delayOverride) {
  clearTimeout(proactiveTimer);
  proactiveTimer = null;
  if (!accessToken) return;
  const expiresAt = tokenExpiryMs(accessToken);
  if (!expiresAt && delayOverride === undefined) return;
  const delay =
    delayOverride !== undefined ? delayOverride : Math.max(MIN_REFRESH_DELAY_MS, expiresAt - Date.now() - REFRESH_LEAD_MS);
  proactiveTimer = setTimeout(() => {
    // eslint-disable-next-line no-use-before-define
    refreshSession().catch((err) => {
      if (err && err.response && err.response.status === 401) {
        // The refresh cookie is gone or revoked: the session is really over.
        setAccessToken(null);
        sessionHandlers.onExpired();
      } else {
        // Offline or server waking up: keep the current token and try again soon.
        scheduleProactiveRefresh(RETRY_AFTER_NETWORK_ERROR_MS);
      }
    });
  }, delay);
}

export function setSocketId(id) {
  socketId = id || null;
}

export function configureSession(handlers) {
  sessionHandlers = { ...sessionHandlers, ...handlers };
}

/* --------------------------------- Clients --------------------------------- */

export const api = axios.create({
  baseURL: `${API_URL}/api`,
  withCredentials: true,
  timeout: 15000,
  headers: { Accept: 'application/json' },
});

// Separate client for /auth/refresh so the refresh call itself is never intercepted/retried.
const refreshClient = axios.create({
  baseURL: `${API_URL}/api`,
  withCredentials: true,
  timeout: 15000,
  headers: { Accept: 'application/json' },
});

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  // Lets the server exclude this tab from its own socket broadcasts.
  if (socketId) {
    config.headers['X-Socket-Id'] = socketId;
  }
  return config;
});

/* ------------------------------ Token refresh ------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let refreshPromise = null;

async function performRefresh(attempt = 0) {
  try {
    const { data } = await refreshClient.post('/auth/refresh');
    setAccessToken(data.accessToken);
    sessionHandlers.onRefreshed(data);
    return data;
  } catch (err) {
    // Another tab rotated the cookie a moment ago; its response updated the shared cookie jar.
    const code = err.response && err.response.data && err.response.data.error && err.response.data.error.code;
    if (err.response && err.response.status === 409 && code === 'REFRESH_IN_PROGRESS' && attempt < 3) {
      await sleep(300 * (attempt + 1));
      return performRefresh(attempt + 1);
    }
    throw err;
  }
}

/**
 * Single-flight refresh: concurrent 401s share one refresh request, so a burst of
 * expired calls never presents the same (single-use) refresh token twice.
 */
export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = performRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

const NO_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'];
const REFRESHABLE_CODES = new Set(['TOKEN_EXPIRED', 'TOKEN_INVALID', 'AUTH_REQUIRED']);

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const status = error.response && error.response.status;
    const code = apiErrorCode(error);

    const eligible =
      original &&
      status === 401 &&
      REFRESHABLE_CODES.has(code) &&
      !original._retry &&
      !NO_REFRESH_PATHS.some((path) => (original.url || '').startsWith(path));

    if (!eligible) {
      return Promise.reject(error);
    }

    original._retry = true;
    try {
      await refreshSession();
    } catch (refreshError) {
      setAccessToken(null);
      sessionHandlers.onExpired();
      return Promise.reject(refreshError);
    }

    original.headers = { ...(original.headers || {}), Authorization: `Bearer ${accessToken}` };
    return api(original);
  }
);

/* --------------------------------- Helpers --------------------------------- */

export function apiErrorCode(error) {
  return (error && error.response && error.response.data && error.response.data.error && error.response.data.error.code) || null;
}

export function apiErrorDetails(error) {
  return (error && error.response && error.response.data && error.response.data.error && error.response.data.error.details) || null;
}

export function apiErrorMessage(error, fallback = 'Something went wrong') {
  const data = error && error.response && error.response.data;
  if (data && data.error) {
    if (data.error.code === 'VALIDATION_ERROR' && Array.isArray(data.error.details) && data.error.details.length > 0) {
      return data.error.details.map((d) => d.message).join(' · ');
    }
    if (data.error.message) return data.error.message;
  }
  if (error && error.code === 'ECONNABORTED') return 'The server took too long to respond';
  if (error && !error.response) return 'Cannot reach the server. Check your connection.';
  return fallback;
}

export default api;
