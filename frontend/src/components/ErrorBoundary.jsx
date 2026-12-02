import { Component } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

/**
 * Last line of defence: without this, an exception thrown while rendering unmounts the whole
 * React tree and the user is left looking at a blank page. Error boundaries must be class
 * components (there is no hook equivalent for componentDidCatch).
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // eslint-disable-next-line no-console
    console.error('[ui] render error', error, info && info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6 text-ink">
        <div className="panel w-full max-w-md p-6 text-center">
          <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-danger/10">
            <AlertTriangle className="h-5 w-5 text-danger" />
          </span>
          <h1 className="text-[15px] font-semibold">Something went wrong</h1>
          <p className="mt-1 text-[13px] text-muted">
            The page hit an unexpected error. Your work is saved on the server; reloading usually fixes this.
          </p>
          <pre className="mt-4 max-h-28 overflow-auto rounded-lg bg-sunken p-2 text-left font-mono text-2xs text-faint">
            {String(error && error.message ? error.message : error)}
          </pre>
          <button type="button" className="btn-primary mt-4" onClick={() => window.location.reload()}>
            <RotateCw className="h-3.5 w-3.5" /> Reload
          </button>
        </div>
      </div>
    );
  }
}
