import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Loader2 } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { AuthLayout } from './Login';

// Mirrors the backend zod password schema.
const PASSWORD_RULES = [
  { test: (p) => p.length >= 8, label: '8+ characters' },
  { test: (p) => /[A-Za-z]/.test(p), label: 'A letter' },
  { test: (p) => /\d/.test(p), label: 'A number' },
];

export default function Register() {
  const register = useAuthStore((s) => s.register);
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const rules = useMemo(() => PASSWORD_RULES.map((rule) => ({ ...rule, ok: rule.test(password) })), [password]);
  const strength = rules.filter((r) => r.ok).length;
  const valid = name.trim().length >= 2 && strength === rules.length;

  const submit = async (event) => {
    event.preventDefault();
    if (!valid) return;
    setError(null);
    setSubmitting(true);
    const result = await register(name.trim(), email.trim(), password);
    setSubmitting(false);
    if (result.ok) {
      navigate('/', { replace: true });
    } else {
      setError(result.error);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="You'll get a personal workspace to start with — invite your team whenever you're ready."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-ink underline decoration-accent decoration-2 underline-offset-4 hover:decoration-ink">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="label">Full name</span>
          <input
            autoComplete="name"
            required
            minLength={2}
            maxLength={80}
            className="input h-10"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ada Lovelace"
          />
        </label>
        <label className="block">
          <span className="label">Work email</span>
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
            autoComplete="new-password"
            required
            maxLength={128}
            className="input h-10"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </label>

        <div>
          <div className="flex gap-1">
            {rules.map((rule, i) => (
              <span
                key={rule.label}
                className={`h-1 flex-1 rounded-full transition-colors duration-300 ${i < strength ? 'bg-accent' : 'bg-ink/10'}`}
              />
            ))}
          </div>
          <ul className="mt-2 flex gap-4">
            {rules.map((rule) => (
              <li key={rule.label} className={`flex items-center gap-1 text-2xs transition-colors ${rule.ok ? 'text-ink' : 'text-faint'}`}>
                <Check className={`h-3 w-3 ${rule.ok ? 'text-success' : ''}`} />
                {rule.label}
              </li>
            ))}
          </ul>
        </div>

        {error && <p className="text-[13px] text-danger">{error}</p>}
        <button type="submit" className="btn-primary h-10 w-full text-[14px]" disabled={submitting || !valid}>
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Create account
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>
    </AuthLayout>
  );
}
