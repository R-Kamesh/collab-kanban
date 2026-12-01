import { memo } from 'react';
import { PRIORITY_META, STATUS_META, initials } from '../lib/ui';

/**
 * Status glyph: a ring that fills as work progresses — dashed for backlog, a pie slice for
 * in-progress / in-review, and a solid disc with a check for done.
 */
export const StatusIcon = memo(function StatusIcon({ status, size = 14, className = '' }) {
  const meta = STATUS_META[status] || STATUS_META.BACKLOG;
  const r = 6;
  const c = 2 * Math.PI * r;

  if (status === 'DONE') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-label={meta.title}>
        <circle cx="8" cy="8" r="7" fill={meta.color} />
        <path d="M5 8.2l2 2 4-4.2" fill="none" stroke="#0a0a0b" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-label={meta.title}>
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke={meta.color}
        strokeWidth="1.6"
        strokeDasharray={status === 'BACKLOG' ? '2.2 2' : undefined}
      />
      {meta.progress > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r / 2}
          fill="none"
          stroke={meta.color}
          strokeWidth={r}
          strokeDasharray={`${(c / 2) * meta.progress} ${c}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
});

/** Priority glyph: signal bars, or a filled alert square for urgent. */
export const PriorityIcon = memo(function PriorityIcon({ priority, size = 14, className = '' }) {
  const meta = PRIORITY_META[priority] || PRIORITY_META.NONE;

  if (priority === 'URGENT') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-label={meta.label}>
        <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill={meta.color} />
        <path d="M8 4.6v4.2" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="8" cy="11.2" r="1" fill="#fff" />
      </svg>
    );
  }

  if (priority === 'NONE' || !priority) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-label={meta.label}>
        {[3, 7, 11].map((x) => (
          <rect key={x} x={x} y="7.25" width="2.5" height="1.5" rx="0.75" fill={meta.color} opacity="0.7" />
        ))}
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-label={meta.label}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2.5 + i * 4.25}
          y={10 - i * 3.25}
          width="2.75"
          height={3.5 + i * 3.25}
          rx="0.9"
          fill={i < meta.bars ? meta.color : 'currentColor'}
          opacity={i < meta.bars ? 1 : 0.18}
        />
      ))}
    </svg>
  );
});

const AVATAR_SIZES = {
  xs: 'h-[18px] w-[18px] text-[8px]',
  sm: 'h-[22px] w-[22px] text-[9px]',
  md: 'h-7 w-7 text-[11px]',
  lg: 'h-9 w-9 text-xs',
};

export const Avatar = memo(function Avatar({ user, size = 'sm', className = '', title }) {
  if (!user) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong text-faint ${AVATAR_SIZES[size]} ${className}`}
        title={title || 'Unassigned'}
      >
        <svg viewBox="0 0 16 16" className="h-[60%] w-[60%]" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="8" cy="5.5" r="2.5" />
          <path d="M3.5 13.5c.8-2.2 2.5-3.3 4.5-3.3s3.7 1.1 4.5 3.3" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  const color = user.avatarColor || '#64748b';
  return (
    <span
      className={`inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-tight text-white ${AVATAR_SIZES[size]} ${className}`}
      style={{ background: `linear-gradient(135deg, ${color}, color-mix(in srgb, ${color} 70%, #000))` }}
      title={title || user.name}
    >
      {initials(user.name)}
    </span>
  );
});

/** Brand mark: three bars of decreasing height, the first lit with the accent. */
export function LogoMark({ className = 'h-7 w-7' }) {
  return (
    <span className={`relative inline-flex items-center justify-center rounded-[9px] bg-ink text-canvas ${className}`}>
      <svg viewBox="0 0 32 32" className="h-full w-full">
        <rect x="7" y="8" width="5" height="16" rx="2" fill="rgb(var(--accent))" />
        <rect x="13.5" y="8" width="5" height="11" rx="2" fill="currentColor" />
        <rect x="20" y="8" width="5" height="7" rx="2" fill="currentColor" opacity="0.55" />
      </svg>
    </span>
  );
}
