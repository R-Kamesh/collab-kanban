/** @type {import('tailwindcss').Config} */

// Semantic colour tokens backed by CSS variables (see src/index.css), so every component
// switches between light and dark themes without per-component `dark:` variants.
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}', './dev/**/*.{js,jsx,html}'],
  theme: {
    extend: {
      colors: {
        canvas: token('canvas'),
        surface: token('surface'),
        raised: token('raised'),
        sunken: token('sunken'),
        line: token('line'),
        'line-strong': token('line-strong'),
        ink: token('ink'),
        muted: token('muted'),
        faint: token('faint'),
        accent: token('accent'),
        'accent-ink': token('accent-ink'),
        'accent-text': token('accent-text'),
        danger: token('danger'),
        warning: token('warning'),
        success: token('success'),
        info: token('info'),
      },
      fontFamily: {
        sans: ['"Geist Variable"', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['"Geist Mono Variable"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      borderRadius: {
        xl: '0.875rem',
        '2xl': '1.125rem',
      },
      boxShadow: {
        card: '0 1px 0 rgb(var(--shadow) / 0.04), 0 1px 2px rgb(var(--shadow) / 0.06)',
        lift: '0 18px 40px -12px rgb(var(--shadow) / 0.35), 0 4px 12px -4px rgb(var(--shadow) / 0.2)',
        panel: '-24px 0 60px -20px rgb(var(--shadow) / 0.35)',
        glow: '0 0 0 1px rgb(var(--accent) / 0.55), 0 0 24px -4px rgb(var(--accent) / 0.45)',
      },
      keyframes: {
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        'slide-up': {
          from: { opacity: 0, transform: 'translateY(6px) scale(0.99)' },
          to: { opacity: 1, transform: 'translateY(0) scale(1)' },
        },
        'slide-in-right': { from: { transform: 'translateX(24px)', opacity: 0 }, to: { transform: 'translateX(0)', opacity: 1 } },
        'pop-in': { from: { opacity: 0, transform: 'scale(0.96)' }, to: { opacity: 1, transform: 'scale(1)' } },
        pulse_ring: {
          '0%': { boxShadow: '0 0 0 0 rgb(var(--accent) / 0.55)' },
          '70%': { boxShadow: '0 0 0 8px rgb(var(--accent) / 0)' },
          '100%': { boxShadow: '0 0 0 0 rgb(var(--accent) / 0)' },
        },
        'card-travel': {
          '0%, 12%': { transform: 'translate(0, 0)' },
          '30%, 45%': { transform: 'translate(calc(100% + 0.75rem), 2.75rem)' },
          '63%, 80%': { transform: 'translate(calc(200% + 1.5rem), 0.5rem)' },
          '100%': { transform: 'translate(0, 0)' },
        },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
      },
      animation: {
        'fade-in': 'fade-in 160ms ease-out',
        'slide-up': 'slide-up 200ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        'slide-in-right': 'slide-in-right 240ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        'pop-in': 'pop-in 140ms ease-out',
        'pulse-ring': 'pulse_ring 1.4s ease-out 2',
        'card-travel': 'card-travel 7s cubic-bezier(0.65, 0, 0.35, 1) infinite',
        shimmer: 'shimmer 1.4s infinite',
      },
    },
  },
  plugins: [],
};
