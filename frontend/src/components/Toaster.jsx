import { AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { useBoardStore } from '../store/useBoardStore';

const STYLES = {
  info: { Icon: Info, accent: 'text-info' },
  warning: { Icon: AlertTriangle, accent: 'text-warning' },
  error: { Icon: AlertCircle, accent: 'text-danger' },
};

export default function Toaster() {
  const notifications = useBoardStore((s) => s.notifications);
  const dismiss = useBoardStore((s) => s.dismissNotification);

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-[340px] flex-col gap-2" aria-live="polite">
      {notifications.map((n) => {
        const { Icon, accent } = STYLES[n.type] || STYLES.info;
        return (
          <div
            key={n.id}
            className="pointer-events-auto flex animate-slide-up items-start gap-2.5 rounded-xl border border-line bg-raised/95 p-3 text-[13px] shadow-lift backdrop-blur"
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${accent}`} />
            <span className="flex-1 text-ink">{n.message}</span>
            <button type="button" onClick={() => dismiss(n.id)} className="text-faint hover:text-ink" aria-label="Dismiss">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
