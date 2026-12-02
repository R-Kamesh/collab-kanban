import { describe, it, expect, vi, beforeEach } from 'vitest';

// The store talks to the network through these two modules; replace both with fakes.
const patch = vi.fn();
vi.mock('../api/axiosClient', () => ({
  api: { patch: (...args) => patch(...args), get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  apiErrorCode: (err) => err?.response?.data?.error?.code ?? null,
  apiErrorDetails: (err) => err?.response?.data?.error?.details ?? null,
  apiErrorMessage: (_err, fallback) => fallback,
}));
vi.mock('../api/socket', () => ({ connectSocket: () => ({ on() {}, off() {}, emit() {}, connected: false }) }));

const { useBoardStore } = await import('./useBoardStore');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function seed(tasks) {
  const map = Object.fromEntries(tasks.map((t) => [t._id, t]));
  useBoardStore.setState({ boardId: 'b1', tasks: map, notifications: [] });
}

const card = (id, status, order, version = 0) => ({ _id: id, number: Number(id.slice(1)), title: id, status, order, version });

describe('moveTask', () => {
  beforeEach(() => {
    patch.mockReset();
    useBoardStore.getState().leaveBoard();
  });

  it('places the card optimistically before the server answers', async () => {
    seed([card('t1', 'BACKLOG', 1024)]);
    const reply = deferred();
    patch.mockReturnValueOnce(reply.promise);

    const move = useBoardStore.getState().moveTask('t1', 'DONE', null, null);
    expect(useBoardStore.getState().tasks.t1.status).toBe('DONE');
    expect(useBoardStore.getState().columnTaskIds.DONE).toEqual(['t1']);

    reply.resolve({ data: { task: card('t1', 'DONE', 1024, 1), rebalanced: [] } });
    await move;
    expect(useBoardStore.getState().tasks.t1.version).toBe(1);
  });

  it('sends a quick second move with the version returned by the first (no false 409)', async () => {
    seed([card('t1', 'BACKLOG', 1024, 5)]);
    const first = deferred();
    const second = deferred();
    patch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const s = useBoardStore.getState();
    const m1 = s.moveTask('t1', 'IN_PROGRESS', null, null);
    const m2 = s.moveTask('t1', 'IN_REVIEW', null, null); // dropped again before the first reply
    const m3 = s.moveTask('t1', 'DONE', null, null); // and again: only the latest drop is sent

    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0][1]).toMatchObject({ status: 'IN_PROGRESS', version: 5 });

    first.resolve({ data: { task: card('t1', 'IN_PROGRESS', 1024, 6), rebalanced: [] } });
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
    expect(patch.mock.calls[1][1]).toMatchObject({ status: 'DONE', version: 6 });
    // While the follow-up is in flight the card stays where the user last dropped it.
    expect(useBoardStore.getState().tasks.t1.status).toBe('DONE');

    second.resolve({ data: { task: card('t1', 'DONE', 1024, 7), rebalanced: [] } });
    await Promise.all([m1, m2, m3]);
    expect(useBoardStore.getState().tasks.t1).toMatchObject({ status: 'DONE', version: 7 });
    expect(useBoardStore.getState().notifications).toEqual([]);
  });

  it('adopts the server copy and warns on a real conflict', async () => {
    seed([card('t1', 'BACKLOG', 1024, 2)]);
    patch.mockRejectedValueOnce({
      response: { data: { error: { code: 'VERSION_CONFLICT', details: { task: card('t1', 'IN_REVIEW', 2048, 3) } } } },
    });
    await useBoardStore.getState().moveTask('t1', 'DONE', null, null);
    const state = useBoardStore.getState();
    expect(state.tasks.t1).toMatchObject({ status: 'IN_REVIEW', version: 3 });
    expect(state.notifications[0].type).toBe('warning');
  });

  it('rolls back to the exact previous position when the server rejects a move', async () => {
    seed([card('t1', 'BACKLOG', 1024, 0), card('t2', 'BACKLOG', 2048, 0)]);
    patch.mockRejectedValueOnce({ response: { status: 500, data: { error: { code: 'INTERNAL_ERROR' } } } });
    await useBoardStore.getState().moveTask('t1', 'BACKLOG', 't2', null);
    expect(useBoardStore.getState().tasks.t1).toMatchObject({ status: 'BACKLOG', order: 1024 });
    expect(useBoardStore.getState().columnTaskIds.BACKLOG).toEqual(['t1', 't2']);
  });
});

describe('applyRealtime', () => {
  beforeEach(() => useBoardStore.getState().leaveBoard());

  it('never lets an older copy overwrite a newer one', () => {
    seed([card('t1', 'DONE', 1024, 4)]);
    useBoardStore.getState().applyRealtime('task:updated', { boardId: 'b1', task: card('t1', 'BACKLOG', 1024, 3) });
    expect(useBoardStore.getState().tasks.t1.status).toBe('DONE');
  });

  it('ignores events for other boards', () => {
    seed([]);
    useBoardStore.getState().applyRealtime('task:created', { boardId: 'other', task: card('t9', 'BACKLOG', 1024) });
    expect(useBoardStore.getState().tasks.t9).toBeUndefined();
  });

  it('highlights a card a teammate touched, then clears the highlight', async () => {
    vi.useFakeTimers();
    seed([card('t1', 'BACKLOG', 1024)]);
    useBoardStore.getState().applyRealtime('task:moved', {
      boardId: 'b1',
      task: card('t1', 'DONE', 1024, 1),
      actor: { _id: 'u2', name: 'Bob' },
    });
    expect(useBoardStore.getState().recentChanges.t1).toMatchObject({ kind: 'moved', name: 'Bob' });
    vi.advanceTimersByTime(3000);
    expect(useBoardStore.getState().recentChanges.t1).toBeUndefined();
    vi.useRealTimers();
  });
});
