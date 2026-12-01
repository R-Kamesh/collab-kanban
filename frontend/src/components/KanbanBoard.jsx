import { useCallback, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useShallow } from 'zustand/react/shallow';
import TaskColumn from './TaskColumn';
import { TaskCardView } from './TaskCard';
import { useBoardStore } from '../store/useBoardStore';
import { apiErrorMessage } from '../api/axiosClient';

function matchesFilter(task, boardKey, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    task.title.toLowerCase().includes(q) ||
    `${boardKey}-${task.number}`.toLowerCase().includes(q) ||
    (task.labels || []).some((label) => label.toLowerCase().includes(q))
  );
}

function findContainer(id, columns) {
  if (Object.prototype.hasOwnProperty.call(columns, id)) return id;
  return Object.keys(columns).find((key) => columns[key].includes(id));
}

/**
 * Multi-column drag-and-drop. While dragging, a local `preview` copy of the column lists is
 * mutated so cards visibly hop between columns; on drop the final neighbours (prev/next) are
 * sent to the store, which applies an optimistic update and reconciles with the server.
 */
export default function KanbanBoard({ filter = '', assigneeFilter = null, priorityFilter = null }) {
  const { tasks, columnTaskIds, columns, members, board, recentChanges } = useBoardStore(
    useShallow((s) => ({
      tasks: s.tasks,
      columnTaskIds: s.columnTaskIds,
      columns: s.columns,
      members: s.members,
      board: s.board,
      recentChanges: s.recentChanges,
    }))
  );
  const moveTask = useBoardStore((s) => s.moveTask);
  const openTask = useBoardStore((s) => s.openTask);
  const createTask = useBoardStore((s) => s.createTask);
  const notify = useBoardStore((s) => s.notify);

  const [activeId, setActiveId] = useState(null);
  const [preview, setPreviewState] = useState(null);
  const previewRef = useRef(null);
  const setPreview = useCallback((updater) => {
    setPreviewState((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater;
      previewRef.current = next;
      return next;
    });
  }, []);

  const boardKey = board ? board.key : '';
  const membersById = useMemo(() => Object.fromEntries(members.map((m) => [m._id, m])), [members]);

  const visibleColumns = useMemo(() => {
    if (!filter && !assigneeFilter && !priorityFilter) return columnTaskIds;
    const result = {};
    Object.entries(columnTaskIds).forEach(([status, ids]) => {
      result[status] = ids.filter((id) => {
        const task = tasks[id];
        if (!task) return false;
        if (assigneeFilter === 'unassigned' && task.assigneeId) return false;
        if (assigneeFilter && assigneeFilter !== 'unassigned' && task.assigneeId !== assigneeFilter) return false;
        if (priorityFilter && task.priority !== priorityFilter) return false;
        return matchesFilter(task, boardKey, filter.trim());
      });
    });
    return result;
  }, [columnTaskIds, tasks, filter, assigneeFilter, priorityFilter, boardKey]);

  const containers = preview || visibleColumns;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragStart = ({ active }) => {
    setActiveId(active.id);
    setPreview(Object.fromEntries(Object.entries(visibleColumns).map(([k, v]) => [k, [...v]])));
  };

  const handleDragOver = ({ active, over }) => {
    if (!over) return;
    setPreview((prev) => {
      if (!prev) return prev;
      const from = findContainer(active.id, prev);
      const to = findContainer(over.id, prev);
      if (!from || !to || from === to) return prev;

      const fromItems = prev[from].filter((id) => id !== active.id);
      const toItems = [...prev[to]];
      let index;
      if (over.id === to) {
        index = toItems.length;
      } else {
        const overIndex = toItems.indexOf(over.id);
        const translated = active.rect.current.translated;
        const isBelow = translated && translated.top > over.rect.top + over.rect.height / 2;
        index = overIndex >= 0 ? overIndex + (isBelow ? 1 : 0) : toItems.length;
      }
      toItems.splice(index, 0, active.id);
      return { ...prev, [from]: fromItems, [to]: toItems };
    });
  };

  const resetDrag = () => {
    setActiveId(null);
    setPreview(null);
  };

  const handleDragEnd = ({ active, over }) => {
    const cols = previewRef.current;
    resetDrag();
    if (!over || !cols) return;

    const container = findContainer(active.id, cols);
    if (!container) return;

    let items = cols[container];
    const overContainer = findContainer(over.id, cols);
    if (overContainer === container && over.id !== container) {
      const oldIndex = items.indexOf(active.id);
      const newIndex = items.indexOf(over.id);
      if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
        items = arrayMove(items, oldIndex, newIndex);
      }
    }

    const index = items.indexOf(active.id);
    const prevId = index > 0 ? items[index - 1] : null;
    const nextId = index < items.length - 1 ? items[index + 1] : null;

    const task = tasks[active.id];
    if (!task) return;
    const original = visibleColumns[task.status] || [];
    const originalIndex = original.indexOf(active.id);
    const unchanged =
      container === task.status &&
      (originalIndex > 0 ? original[originalIndex - 1] : null) === prevId &&
      (originalIndex < original.length - 1 ? original[originalIndex + 1] : null) === nextId;
    if (unchanged) return;

    moveTask(active.id, container, prevId, nextId);
  };

  const handleQuickAdd = useCallback(
    async (status, title) => {
      try {
        await createTask({ title, status });
        return true;
      } catch (err) {
        notify('error', apiErrorMessage(err, 'Could not create task'));
        return false;
      }
    },
    [createTask, notify]
  );

  const activeTask = activeId ? tasks[activeId] : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={resetDrag}
    >
      <div className="scrollbar-thin flex h-full min-h-0 gap-3 overflow-x-auto px-5 pb-4 pt-1">
        {columns.map((column) => (
          <TaskColumn
            key={column.status}
            status={column.status}
            title={column.title}
            taskIds={containers[column.status] || []}
            totalCount={(columnTaskIds[column.status] || []).length}
            tasks={tasks}
            membersById={membersById}
            boardKey={boardKey}
            recentChanges={recentChanges}
            onOpenTask={openTask}
            onQuickAdd={handleQuickAdd}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={{ duration: 200, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }}>
        {activeTask ? (
          <div className="w-[284px]">
            <TaskCardView
              task={activeTask}
              boardKey={boardKey}
              assignee={activeTask.assigneeId ? membersById[activeTask.assigneeId] : null}
              overlay
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
