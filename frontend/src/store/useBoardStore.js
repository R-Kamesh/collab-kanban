import { create } from 'zustand';
import { api, apiErrorCode, apiErrorDetails, apiErrorMessage } from '../api/axiosClient';
import { connectSocket } from '../api/socket';
import { STATUSES, STATUS_META } from '../lib/ui';

const ORDER_GAP = 1024;
const MAX_NOTIFICATIONS = 4;
const NOTIFICATION_TTL_MS = 4500;
const RECENT_CHANGE_TTL_MS = 2600;

/** Socket events this store reacts to; all routed through applyRealtime(). */
const REALTIME_EVENTS = [
  'presence:update',
  'task:created',
  'task:updated',
  'task:moved',
  'task:deleted',
  'task:commented',
  'board:updated',
  'board:deleted',
  'board:access-revoked',
  'workspace:members-changed',
  'workspace:role-changed',
];

/* -------------------------------- Helpers -------------------------------- */

function compareTasks(a, b) {
  return a.order - b.order || a.number - b.number;
}

/** Column id lists are derived once per mutation so selectors return stable references. */
function buildColumns(tasks) {
  const columns = Object.fromEntries(STATUSES.map((status) => [status, []]));
  Object.values(tasks)
    .sort(compareTasks)
    .forEach((task) => {
      if (!columns[task.status]) columns[task.status] = [];
      columns[task.status].push(task._id);
    });
  return columns;
}

function orderBetween(prevOrder, nextOrder) {
  const hasPrev = typeof prevOrder === 'number';
  const hasNext = typeof nextOrder === 'number';
  if (!hasPrev && !hasNext) return ORDER_GAP;
  if (!hasPrev) return nextOrder - ORDER_GAP;
  if (!hasNext) return prevOrder + ORDER_GAP;
  return (prevOrder + nextOrder) / 2;
}

function emptyBoardState() {
  return {
    boardId: null,
    board: null,
    workspace: null,
    columns: STATUSES.map((status) => ({ status, title: STATUS_META[status].title })),
    members: [],
    tasks: {},
    columnTaskIds: buildColumns({}),
    loading: false,
    error: null,
    errorCode: null,
    removed: null,
    cacheStatus: null,
    responseTimeMs: null,
    activeUsers: [],
    recentChanges: {},
    openTaskId: null,
    newTaskStatus: 'BACKLOG',
    taskDetail: null,
    taskDetailLoading: false,
    taskDetailError: null,
    remoteDetailChange: null,
  };
}

let detachSocket = null;
let notificationSeq = 0;
let refreshInFlight = null;
let refreshQueued = false;
// Per-task move queue. A move request carries the version the client last saw; firing a second
// move before the first one's reply would send a stale version and earn a false 409. Instead,
// moves for one card run one at a time, and drops made while a request is in flight collapse
// into a single follow-up that uses the version the server just returned.
const moveQueues = new Map();
// Incremented on every load/leave so a stale in-flight load (e.g. React StrictMode's
// mount → unmount → mount) can never apply its payload or attach a second set of listeners.
let loadSeq = 0;
const recentTimers = new Map();

/* --------------------------------- Store --------------------------------- */

export const useBoardStore = create((set, get) => {
  const notify = (type, message) => {
    notificationSeq += 1;
    const id = notificationSeq;
    set((state) => ({ notifications: [...state.notifications, { id, type, message }].slice(-MAX_NOTIFICATIONS) }));
    setTimeout(() => get().dismissNotification(id), NOTIFICATION_TTL_MS);
  };

  const mutateTasks = (mutator) =>
    set((state) => {
      const tasks = { ...state.tasks };
      mutator(tasks);
      return { tasks, columnTaskIds: buildColumns(tasks) };
    });

  /** Last-writer-wins by version: never let an older copy overwrite a newer one. */
  const upsertTasks = (incoming) =>
    mutateTasks((tasks) => {
      incoming.forEach((task) => {
        if (!task || !task._id) return;
        const current = tasks[task._id];
        if (current && current.version > task.version) return;
        tasks[task._id] = { ...current, ...task };
      });
    });

  const applyRebalanced = (list) =>
    mutateTasks((tasks) => {
      list.forEach((entry) => {
        const current = tasks[entry._id];
        if (current && current.version <= entry.version) {
          tasks[entry._id] = { ...current, order: entry.order, version: entry.version };
        }
      });
    });

  /** Briefly highlight a card a teammate just touched (drives the live "pulse" on cards). */
  const markRecent = (taskId, actor, kind) => {
    if (!taskId) return;
    const member = actor ? get().members.find((m) => m._id === actor._id) : null;
    set((state) => ({
      recentChanges: {
        ...state.recentChanges,
        [taskId]: {
          kind,
          name: actor ? actor.name : 'Someone',
          color: member ? member.avatarColor : null,
          at: Date.now(),
        },
      },
    }));
    clearTimeout(recentTimers.get(taskId));
    recentTimers.set(
      taskId,
      setTimeout(() => {
        recentTimers.delete(taskId);
        set((state) => {
          const recentChanges = { ...state.recentChanges };
          delete recentChanges[taskId];
          return { recentChanges };
        });
      }, RECENT_CHANGE_TTL_MS)
    );
  };

  /** Keep an open task panel in step with remote edits. */
  const syncDetail = (task, actor) => {
    const { openTaskId, taskDetail } = get();
    if (!taskDetail || openTaskId !== task._id || task.version < taskDetail.version) return;
    set({
      taskDetail: { ...taskDetail, ...task, comments: taskDetail.comments },
      remoteDetailChange: { version: task.version, actor: actor || null, at: Date.now() },
    });
  };

  const applyBoardPayload = (response) => {
    const data = response.data;
    const tasks = Object.fromEntries(data.tasks.map((task) => [task._id, task]));
    set({
      board: data.board,
      workspace: data.workspace,
      columns: data.columns,
      members: data.members,
      tasks,
      columnTaskIds: buildColumns(tasks),
      loading: false,
      error: null,
      errorCode: null,
      cacheStatus: response.headers['x-cache'] || null,
      responseTimeMs: Number(response.headers['x-response-time-ms']) || null,
    });
  };

  const attachSocket = (boardId) => {
    const socket = connectSocket();
    let joinedOnce = false;

    const join = () => {
      socket.emit('board:join', { boardId }, (response) => {
        if (get().boardId !== boardId) return;
        if (response && response.ok) {
          joinedOnce = true;
          set({ activeUsers: response.users });
        } else if (response && response.error) {
          notify('error', `Live updates unavailable: ${response.error.message}`);
        }
      });
    };

    const onConnect = () => {
      // Catch up on anything missed while disconnected (not needed on the first join).
      if (joinedOnce) get().refreshBoard();
      join();
    };
    const handlers = REALTIME_EVENTS.map((event) => [event, (payload) => get().applyRealtime(event, payload)]);

    socket.on('connect', onConnect);
    handlers.forEach(([event, handler]) => socket.on(event, handler));
    if (socket.connected) join();

    return () => {
      socket.off('connect', onConnect);
      handlers.forEach(([event, handler]) => socket.off(event, handler));
      if (socket.connected) socket.emit('board:leave', { boardId });
    };
  };

  return {
    ...emptyBoardState(),
    notifications: [],

    /* ------------------------------ Board ------------------------------ */

    async loadBoard(boardId) {
      if (detachSocket) {
        detachSocket();
        detachSocket = null;
      }
      loadSeq += 1;
      const seq = loadSeq;
      set({ ...emptyBoardState(), boardId, loading: true });
      try {
        const response = await api.get(`/boards/${boardId}`);
        if (seq !== loadSeq) return;
        applyBoardPayload(response);
        detachSocket = attachSocket(boardId);
      } catch (err) {
        if (seq !== loadSeq) return;
        set({ loading: false, error: apiErrorMessage(err, 'Unable to load board'), errorCode: apiErrorCode(err) });
      }
    },

    /** Silent re-fetch (after reconnects or membership changes). */
    async refreshBoard() {
      const { boardId } = get();
      if (!boardId) return;
      if (refreshInFlight) {
        // The in-flight request may have been answered before the change that triggered this
        // call, so run exactly one more refresh after it instead of dropping the request.
        refreshQueued = true;
        return;
      }
      refreshInFlight = api
        .get(`/boards/${boardId}`)
        .then((response) => {
          if (get().boardId === boardId) applyBoardPayload(response);
        })
        .catch((err) => {
          const code = apiErrorCode(err);
          if (code === 'WORKSPACE_NOT_FOUND' || code === 'BOARD_NOT_FOUND') {
            set({ removed: code === 'BOARD_NOT_FOUND' ? 'deleted' : 'revoked' });
          }
        })
        .finally(() => {
          refreshInFlight = null;
          if (refreshQueued) {
            refreshQueued = false;
            get().refreshBoard();
          }
        });
    },

    leaveBoard() {
      loadSeq += 1;
      if (detachSocket) {
        detachSocket();
        detachSocket = null;
      }
      recentTimers.forEach((timer) => clearTimeout(timer));
      recentTimers.clear();
      refreshQueued = false;
      set({ ...emptyBoardState() });
    },

    /**
     * Single entry point for every real-time event (socket handlers call this; the mock
     * preview harness calls it directly to simulate teammates).
     */
    applyRealtime(event, payload) {
      const { boardId } = get();
      if (!payload || !boardId) return;
      const forThisBoard = payload.boardId === boardId;

      switch (event) {
        case 'presence:update':
          if (forThisBoard) set({ activeUsers: payload.users });
          break;
        case 'task:created':
          if (!forThisBoard) return;
          upsertTasks([payload.task]);
          markRecent(payload.task._id, payload.actor, 'created');
          break;
        case 'task:updated':
          if (!forThisBoard) return;
          upsertTasks([payload.task]);
          syncDetail(payload.task, payload.actor);
          markRecent(payload.task._id, payload.actor, 'updated');
          break;
        case 'task:moved':
          if (!forThisBoard) return;
          upsertTasks([payload.task]);
          if (payload.rebalanced && payload.rebalanced.length) applyRebalanced(payload.rebalanced);
          syncDetail(payload.task, payload.actor);
          markRecent(payload.task._id, payload.actor, 'moved');
          break;
        case 'task:deleted':
          if (!forThisBoard) return;
          mutateTasks((tasks) => {
            delete tasks[payload.taskId];
          });
          if (get().openTaskId === payload.taskId) {
            set({ openTaskId: null, taskDetail: null });
            notify('warning', `${payload.actor ? payload.actor.name : 'Someone'} deleted the task you were viewing.`);
          }
          break;
        case 'task:commented': {
          if (!forThisBoard) return;
          mutateTasks((tasks) => {
            if (tasks[payload.taskId]) {
              tasks[payload.taskId] = { ...tasks[payload.taskId], commentCount: payload.commentCount };
            }
          });
          markRecent(payload.taskId, payload.actor, 'commented');
          const { taskDetail, openTaskId } = get();
          if (taskDetail && openTaskId === payload.taskId && !taskDetail.comments.some((c) => c._id === payload.comment._id)) {
            set({
              taskDetail: { ...taskDetail, comments: [...taskDetail.comments, payload.comment], commentCount: payload.commentCount },
            });
          }
          break;
        }
        case 'board:updated':
          if (forThisBoard) set((state) => ({ board: { ...state.board, ...payload.board } }));
          break;
        case 'board:deleted':
          if (forThisBoard) set({ removed: 'deleted' });
          break;
        case 'board:access-revoked':
          if (forThisBoard) set({ removed: 'revoked' });
          break;
        case 'workspace:members-changed':
        case 'workspace:role-changed':
          get().refreshBoard();
          break;
        default:
          break;
      }
    },

    /* ------------------------------ Tasks ------------------------------ */

    /**
     * Optimistic drag-and-drop move. The card is placed locally right away; the server reply
     * (or a 409 with the authoritative copy) then reconciles.
     */
    async moveTask(taskId, status, prevTaskId, nextTaskId) {
      const state = get();
      const task = state.tasks[taskId];
      if (!task) return;

      // Optimistic placement happens immediately for every drop.
      const prevOrder = prevTaskId && state.tasks[prevTaskId] ? state.tasks[prevTaskId].order : undefined;
      const nextOrder = nextTaskId && state.tasks[nextTaskId] ? state.tasks[nextTaskId].order : undefined;
      upsertTasks([{ ...task, status, order: orderBetween(prevOrder, nextOrder) }]);

      const target = { status, prevTaskId: prevTaskId || null, nextTaskId: nextTaskId || null };
      const existing = moveQueues.get(taskId);
      if (existing) {
        existing.pending = target; // latest drop wins; sent when the in-flight request returns
        return;
      }

      const queue = { pending: null };
      moveQueues.set(taskId, queue);
      const snapshot = { ...task };
      let request = target;
      let first = true;
      try {
        while (request) {
          const current = get().tasks[taskId];
          if (!current) break; // deleted meanwhile
          try {
            const { data } = await api.patch(`/tasks/${taskId}/move`, { ...request, version: current.version });
            if (data.rebalanced && data.rebalanced.length) {
              applyRebalanced(data.rebalanced.filter((r) => r._id !== taskId));
            }
            if (queue.pending) {
              // Another drop is queued: adopt the server's version but keep the local position.
              mutateTasks((tasks) => {
                if (tasks[taskId]) tasks[taskId] = { ...tasks[taskId], version: data.task.version };
              });
            } else {
              upsertTasks([data.task]);
            }
          } catch (err) {
            queue.pending = null;
            if (apiErrorCode(err) === 'VERSION_CONFLICT') {
              const details = apiErrorDetails(err);
              if (details && details.task) upsertTasks([{ ...details.task, version: details.task.version }]);
              notify('warning', 'Someone else changed this card first — showing the latest version.');
            } else {
              notify('error', apiErrorMessage(err, 'Could not move the task'));
              // Undo locally: exact snapshot for a first failure, otherwise ask the server.
              if (first) {
                mutateTasks((tasks) => {
                  if (tasks[taskId]) tasks[taskId] = snapshot;
                });
              } else {
                get().refreshBoard();
              }
            }
            break;
          }
          first = false;
          request = queue.pending;
          queue.pending = null;
        }
      } finally {
        moveQueues.delete(taskId);
      }
    },

    async createTask(input) {
      const { boardId } = get();
      const { data } = await api.post('/tasks', { ...input, boardId });
      upsertTasks([data.task]);
      return data.task;
    },

    /** Returns { ok: true, task } or { ok: false, conflict } on a 409 version mismatch. */
    async updateTask(taskId, changes, version) {
      try {
        const { data } = await api.patch(`/tasks/${taskId}`, { ...changes, version });
        upsertTasks([data.task]);
        const { taskDetail } = get();
        if (taskDetail && taskDetail._id === taskId) {
          set({ taskDetail: { ...taskDetail, ...data.task, comments: taskDetail.comments } });
        }
        return { ok: true, task: data.task };
      } catch (err) {
        if (apiErrorCode(err) === 'VERSION_CONFLICT') {
          const details = apiErrorDetails(err);
          if (details && details.task) {
            upsertTasks([details.task]);
            const { taskDetail } = get();
            if (taskDetail && taskDetail._id === taskId) {
              set({ taskDetail: { ...taskDetail, ...details.task, comments: taskDetail.comments } });
            }
          }
          return { ok: false, conflict: details ? details.task : null };
        }
        throw err;
      }
    },

    async deleteTask(taskId) {
      await api.delete(`/tasks/${taskId}`);
      mutateTasks((tasks) => {
        delete tasks[taskId];
      });
      if (get().openTaskId === taskId) set({ openTaskId: null, taskDetail: null });
    },

    async addComment(taskId, body) {
      const { data } = await api.post(`/tasks/${taskId}/comments`, { body });
      mutateTasks((tasks) => {
        if (tasks[taskId]) tasks[taskId] = { ...tasks[taskId], commentCount: data.commentCount };
      });
      const { taskDetail } = get();
      if (taskDetail && taskDetail._id === taskId && !taskDetail.comments.some((c) => c._id === data.comment._id)) {
        set({ taskDetail: { ...taskDetail, comments: [...taskDetail.comments, data.comment], commentCount: data.commentCount } });
      }
      return data.comment;
    },

    /* ------------------------------ Panel ------------------------------ */

    async openTask(taskId) {
      set({ openTaskId: taskId, taskDetail: null, taskDetailLoading: true, taskDetailError: null, remoteDetailChange: null });
      try {
        const { data } = await api.get(`/tasks/${taskId}`);
        if (get().openTaskId !== taskId) return;
        set({ taskDetail: data.task, taskDetailLoading: false });
      } catch (err) {
        if (get().openTaskId !== taskId) return;
        set({ taskDetailLoading: false, taskDetailError: apiErrorMessage(err, 'Unable to load task') });
      }
    },

    openNewTask(status = 'BACKLOG') {
      set({ openTaskId: 'new', newTaskStatus: status, taskDetail: null, taskDetailLoading: false, taskDetailError: null, remoteDetailChange: null });
    },

    closeTask() {
      set({ openTaskId: null, taskDetail: null, taskDetailLoading: false, taskDetailError: null, remoteDetailChange: null });
    },

    /* --------------------------- Notifications --------------------------- */

    notify,

    dismissNotification(id) {
      set((state) => ({ notifications: state.notifications.filter((n) => n.id !== id) }));
    },
  };
});
