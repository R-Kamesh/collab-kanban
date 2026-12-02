import { Avatar } from './Glyphs';

export { Avatar };

/**
 * Live presence for the current board, fed by `presence:update` socket events
 * (backed by per-tab leases in the Redis sorted set presence:lease:{boardId}).
 */
export default function ActiveUsersBadge({ users, currentUserId, max = 4 }) {
  const list = Array.isArray(users) ? users : [];
  const ordered = [...list.filter((u) => u._id === currentUserId), ...list.filter((u) => u._id !== currentUserId)];
  const visible = ordered.slice(0, max);
  const overflow = ordered.length - visible.length;
  const others = ordered.length - (ordered.some((u) => u._id === currentUserId) ? 1 : 0);

  return (
    <div
      role="status"
      aria-label="People on this board"
      className="group relative flex items-center gap-2 rounded-full border border-line bg-surface py-0.5 pl-1 pr-2.5 shadow-card"
    >
      <div className="flex -space-x-1.5">
        {visible.map((user) => (
          <span key={user._id} className="relative">
            <Avatar user={user} size="sm" className="ring-2 ring-surface" />
            <span className="absolute -bottom-px -right-px h-[7px] w-[7px] rounded-full border-[1.5px] border-surface bg-success" />
          </span>
        ))}
        {overflow > 0 && (
          <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-sunken text-[9px] font-semibold text-muted ring-2 ring-surface">
            +{overflow}
          </span>
        )}
      </div>
      <span className="text-2xs font-medium text-muted">
        {others > 0 ? `${others} other${others === 1 ? '' : 's'} here` : 'Only you'}
      </span>

      <div className="pointer-events-none absolute right-0 top-full z-30 mt-2 w-52 origin-top-right scale-95 rounded-xl border border-line bg-raised p-1.5 opacity-0 shadow-lift transition-all group-hover:pointer-events-auto group-hover:scale-100 group-hover:opacity-100">
        <p className="px-2 pb-1 pt-0.5 text-2xs font-medium uppercase tracking-[0.08em] text-faint">On this board now</p>
        {ordered.map((user) => (
          <div key={user._id} className="flex items-center gap-2 rounded-md px-2 py-1 text-[12.5px]">
            <Avatar user={user} size="xs" />
            <span className="flex-1 truncate">{user.name}</span>
            {user._id === currentUserId && <span className="text-2xs text-faint">you</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
