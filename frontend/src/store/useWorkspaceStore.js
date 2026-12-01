import { create } from 'zustand';
import { api, apiErrorMessage } from '../api/axiosClient';
import { connectSocket } from '../api/socket';

const LAST_WORKSPACE_KEY = 'ck-last-workspace';

/** Server events that change what the sidebar / dashboard show. */
const REFRESH_EVENTS = [
  'workspace:joined',
  'workspace:removed',
  'workspace:updated',
  'workspace:deleted',
  'workspace:role-changed',
  'board:created',
  'board:removed',
];

function readLastWorkspace() {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY);
  } catch (err) {
    return null;
  }
}

let detachRealtime = null;

/**
 * Workspace list + per-workspace detail (members and boards), shared by the sidebar,
 * the dashboard and the command palette.
 */
export const useWorkspaceStore = create((set, get) => ({
  workspaces: [],
  listStatus: 'idle', // idle | loading | ready | error
  listError: null,
  details: {}, // workspaceId -> { workspace, boards }
  detailErrors: {},
  currentWorkspaceId: readLastWorkspace(),

  setCurrentWorkspace(workspaceId) {
    if (!workspaceId || workspaceId === get().currentWorkspaceId) return;
    try {
      localStorage.setItem(LAST_WORKSPACE_KEY, workspaceId);
    } catch (err) {
      // Non-fatal: the selection just won't persist across reloads.
    }
    set({ currentWorkspaceId: workspaceId });
    if (!get().details[workspaceId]) get().loadWorkspace(workspaceId);
  },

  /** The selected workspace, falling back to the first one the user belongs to. */
  resolvedWorkspaceId() {
    const { workspaces, currentWorkspaceId } = get();
    if (currentWorkspaceId && workspaces.some((w) => w._id === currentWorkspaceId)) return currentWorkspaceId;
    return workspaces[0] ? workspaces[0]._id : null;
  },

  async loadWorkspaces() {
    if (get().listStatus === 'idle') set({ listStatus: 'loading' });
    try {
      const { data } = await api.get('/workspaces');
      set({ workspaces: data.workspaces, listStatus: 'ready', listError: null });
      const id = get().resolvedWorkspaceId();
      if (id && !get().details[id]) await get().loadWorkspace(id);
    } catch (err) {
      set({ listStatus: 'error', listError: apiErrorMessage(err, 'Unable to load workspaces') });
    }
  },

  async loadWorkspace(workspaceId) {
    if (!workspaceId) return;
    try {
      const { data } = await api.get(`/workspaces/${workspaceId}`);
      set((state) => ({
        details: { ...state.details, [workspaceId]: data },
        detailErrors: { ...state.detailErrors, [workspaceId]: null },
      }));
    } catch (err) {
      set((state) => ({
        detailErrors: { ...state.detailErrors, [workspaceId]: apiErrorMessage(err, 'Unable to load workspace') },
      }));
    }
  },

  /** Re-fetch the list and every workspace detail already loaded. */
  async refresh() {
    await get().loadWorkspaces();
    const ids = Object.keys(get().details).filter((id) => get().workspaces.some((w) => w._id === id));
    await Promise.all(ids.map((id) => get().loadWorkspace(id)));
    // Drop details for workspaces we no longer belong to.
    set((state) => {
      const details = {};
      ids.forEach((id) => {
        if (state.details[id]) details[id] = state.details[id];
      });
      return { details };
    });
  },

  async createWorkspace(name, description = '') {
    const { data } = await api.post('/workspaces', { name, description });
    await get().loadWorkspaces();
    get().setCurrentWorkspace(data.workspace._id);
    await get().loadWorkspace(data.workspace._id);
    return data.workspace;
  },

  async createBoard(workspaceId, input) {
    const { data } = await api.post(`/workspaces/${workspaceId}/boards`, input);
    await Promise.all([get().loadWorkspace(workspaceId), get().loadWorkspaces()]);
    return data.board;
  },

  async deleteBoard(workspaceId, boardId) {
    await api.delete(`/boards/${boardId}`);
    await Promise.all([get().loadWorkspace(workspaceId), get().loadWorkspaces()]);
  },

  async deleteWorkspace(workspaceId) {
    await api.delete(`/workspaces/${workspaceId}`);
    set((state) => {
      const details = { ...state.details };
      delete details[workspaceId];
      return { details, currentWorkspaceId: state.currentWorkspaceId === workspaceId ? null : state.currentWorkspaceId };
    });
    await get().loadWorkspaces();
  },

  async inviteMember(workspaceId, email, role) {
    await api.post(`/workspaces/${workspaceId}/members`, { email, role });
    await get().loadWorkspace(workspaceId);
  },

  async changeRole(workspaceId, userId, role) {
    await api.patch(`/workspaces/${workspaceId}/members/${userId}`, { role });
    await get().loadWorkspace(workspaceId);
  },

  async removeMember(workspaceId, userId, { self = false } = {}) {
    await api.delete(`/workspaces/${workspaceId}/members/${userId}`);
    if (self) {
      set((state) => {
        const details = { ...state.details };
        delete details[workspaceId];
        return { details, currentWorkspaceId: null };
      });
      await get().loadWorkspaces();
    } else {
      await get().loadWorkspace(workspaceId);
    }
  },

  /** Subscribe once to workspace-level socket events (invites, removals, new boards). */
  attachRealtime() {
    if (detachRealtime) return;
    const socket = connectSocket();
    const handler = () => {
      get().refresh();
    };
    REFRESH_EVENTS.forEach((event) => socket.on(event, handler));
    detachRealtime = () => REFRESH_EVENTS.forEach((event) => socket.off(event, handler));
  },

  reset() {
    if (detachRealtime) {
      detachRealtime();
      detachRealtime = null;
    }
    set({ workspaces: [], listStatus: 'idle', listError: null, details: {}, detailErrors: {} });
  },
}));
