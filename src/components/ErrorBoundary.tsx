import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function formatBoundaryMessage(error: Error): string {
  const raw = error.message || 'An unexpected application error occurred.';
  if (raw.startsWith('{') && raw.includes('"operationType"')) {
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string | null };
      const op = parsed.operationType ? ` (${parsed.operationType}${parsed.path ? ` ${parsed.path}` : ''})` : '';
      return `Cloud Firestore permission or sync error${op}: ${parsed.error || 'Access denied'}`;
    } catch {
      return raw;
    }
  }
  return raw;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatBoundaryMessage(error),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="dd-app flex min-h-screen items-center justify-center px-5 py-12">
          <div className="dd-card-elevated w-full max-w-lg p-6 sm:p-8">
            <div className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700">
              <AlertTriangle className="h-4 w-4" />
              Ledger Recovery
            </div>
            <h1 className="dd-heading mt-4 text-2xl font-bold text-slate-900">
              Something went wrong on screen
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Your saved cloud and browser data remains intact. Reload to restore your workspace.
            </p>
            <p className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs font-medium text-slate-700">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
            >
              <RotateCcw className="h-4 w-4" />
              Reload Dukaan Dost
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
