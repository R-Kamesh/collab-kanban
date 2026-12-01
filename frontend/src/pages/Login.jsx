import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2, Radio, ShieldCheck, Zap } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { LogoMark, StatusIcon } from '../components/Glyphs';

function SkeletonCard({ wide = false, tag = null }) {
  return (
    <div className="rounded-[10px] border border-line bg-raised p-3 shadow-card">
      <div className="mb-2 h-1.5 w-8 rounded-full bg-ink/15" />
      <div className={`h-2 rounded-full bg-ink/25 ${wide ? 'w-11/12' : 'w-3/4'}`} />
      <div className="mt-1.5 h-2 w-1/2 rounded-full bg-ink/15" />
      <div className="mt-3 flex items-center gap-1.5">
        {tag && <span className="h-3 w-10 rounded" style={{ backgroundColor: `${tag}33` }} />}
        <span className="ml-auto h-3.5 w-3.5 rounded-full bg-ink/20" />
      </div>
    </div>
  );
}

/** Decorative live board: one card glides between columns, carried by a teammate's cursor. */
function LiveBoardIllustration() {
  const columns = [
    { status: 'BACKLOG', title: 'Backlog', cards: [{ wide: true, tag: '#60a5fa' }, { tag: null }] },
    { status: 'IN_PROGRESS', title: 'In Progress', cards: [{ tag: '#f5a524' }, { wide: true, tag: '#f472b6' }, { tag: null }] },
    { status: 'DONE', title: 'Done', cards: [{ wide: true, tag: '#3dd68c' }] },
  ];
  return (
    <div className="relative w-full max-w-[520px]">
      <div className="grid grid-cols-3 gap-3">
        {columns.map((col) => (
          <div key={col.status}>
            <div className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold text-ink/80">
              <StatusIcon status={col.status} size={12} />
              {col.title}
            </div>
            <div className="space-y-2 rounded-xl bg-sunken/80 p-1.5 pt-[4.4rem]">
              {col.cards.map((card, i) => (
                <SkeletonCard key={i} wide={card.wide} tag={card.tag} />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* The travelling card spans exactly one column, so translate(100% + gap) = next column. */}
      <div className="absolute left-0 top-[1.9rem] w-[calc((100%-1.5rem)/3)] animate-card-travel px-1.5">
        <div className="relative rounded-[10px] border border-accent/70 bg-raised p-3 shadow-glow">
          <div className="mb-2 flex items-center gap-1.5">
            <span className="font-mono text-[9px] text-faint">PR-42</span>
            <span className="ml-auto h-2 w-2 rounded-full bg-accent" />
          </div>
          <div className="h-2 w-10/12 rounded-full bg-ink/40" />
          <div className="mt-1.5 h-2 w-1/2 rounded-full bg-ink/20" />
          <svg className="absolute -bottom-4 -right-3 h-5 w-5 drop-shadow" viewBox="0 0 24 24">
            <path d="M5 3l14 8-6.5 1.5L9 19z" fill="rgb(var(--accent))" stroke="#0a0a0b" strokeWidth="1.5" strokeLinejoin="round" />
          </svg>
          <span className="absolute -bottom-9 right-[-2.6rem] whitespace-nowrap rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-ink">
            Bob is moving this
          </span>
        </div>
      </div>
    </div>
  );
}

export function AuthLayout({ title, subtitle, children, footer }) {
  return (
    <div className="grid min-h-full bg-canvas lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-center gap-2.5">
          <LogoMark className="h-8 w-8" />
          <span className="text-[15px] font-semibold tracking-tight">
            collab<span className="text-faint">/</span>kanban
          </span>
        </div>

        <div className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-[360px] animate-slide-up">
            <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-balance">{title}</h1>
            <p className="mt-2 text-[14px] text-muted">{subtitle}</p>
            <div className="mt-8">{children}</div>
            <p className="mt-8 text-[13px] text-muted">{footer}</p>
          </div>
        </div>

        <p className="text-2xs text-faint">Real-time Kanban · React · Socket.io · Redis · MongoDB</p>
      </div>

      {/* Showcase panel — always rendered with the dark tokens. */}
      <div className="dark relative hidden overflow-hidden bg-canvas text-ink lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="bg-grid absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" />
        <div className="absolute -right-40 -top-40 h-[520px] w-[520px] rounded-full bg-accent/20 blur-[120px]" />
        <div className="absolute -bottom-48 left-10 h-[420px] w-[420px] rounded-full bg-[#9b7bf7]/15 blur-[120px]" />

        <div className="relative">
          <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface/70 px-3 py-1 text-2xs font-medium text-muted backdrop-blur">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inset-0 animate-ping rounded-full bg-accent" />
              <span className="relative h-1.5 w-1.5 rounded-full bg-accent" />
            </span>
            Live collaboration
          </span>
          <h2 className="mt-6 max-w-md text-[40px] font-semibold leading-[1.05] tracking-tight text-balance">
            Plan together. <span className="text-faint">See every move as it happens.</span>
          </h2>
        </div>

        <div className="relative flex justify-center py-10">
          <LiveBoardIllustration />
        </div>

        <ul className="relative grid grid-cols-3 gap-4 text-[12.5px]">
          {[
            { Icon: Radio, title: 'Instant sync', body: 'Socket.io rooms fan out over Redis pub/sub.' },
            { Icon: ShieldCheck, title: 'No lost edits', body: 'Versioned writes reject stale saves with 409.' },
            { Icon: Zap, title: 'Fast boards', body: 'Redis cache-aside serves boards in ~1 ms.' },
          ].map(({ Icon, title, body }) => (
            <li key={title} className="rounded-xl border border-line bg-surface/60 p-3.5 backdrop-blur">
              <Icon className="mb-2 h-4 w-4 text-accent" />
              <p className="font-medium text-ink">{title}</p>
              <p className="mt-0.5 text-muted">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function Login() {
  const login = useAuthStore((s) => s.login);
  const sessionMessage = useAuthStore((s) => s.sessionMessage);
  const clearSessionMessage = useAuthStore((s) => s.clearSessionMessage);
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const redirectTo = (location.state && location.state.from && location.state.from.pathname) || '/';

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    clearSessionMessage();
    setSubmitting(true);
    const result = await login(email.trim(), password);
    setSubmitting(false);
    if (result.ok) {
      navigate(redirectTo, { replace: true });
    } else {
      setError(result.error);
    }
  };

  const fillDemo = () => {
    setEmail('alice@demo.test');
    setPassword('Password123');
  };

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to pick up where your team left off."
      footer={
        <>
          New here?{' '}
          <Link to="/register" className="font-medium text-ink underline decoration-accent decoration-2 underline-offset-4 hover:decoration-ink">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {sessionMessage && (
          <div className="rounded-lg border border-warning/30 bg-warning/[0.08] px-3 py-2 text-[13px] text-ink">{sessionMessage}</div>
        )}
        <label className="block">
          <span className="label">Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            className="input h-10"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
          />
        </label>
        <label className="block">
          <span className="label">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            className="input h-10"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </label>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <button type="submit" className="btn-primary h-10 w-full text-[14px]" disabled={submitting}>
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Sign in
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={fillDemo}
          className="flex w-full items-center gap-3 rounded-lg border border-dashed border-line-strong px-3 py-2.5 text-left transition-colors hover:border-accent hover:bg-accent/[0.06]"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-sunken font-mono text-[11px] text-muted">D</span>
          <span className="flex-1">
            <span className="block text-[12.5px] font-medium">Use the seeded demo account</span>
            <span className="block font-mono text-2xs text-faint">alice@demo.test · Password123</span>
          </span>
        </button>
      </form>
    </AuthLayout>
  );
}
