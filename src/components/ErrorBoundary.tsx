import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught application error:', error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      let friendlyMessage =
        'Something went wrong while syncing live alerts. Please reload the page to reconnect.';
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string };
        if (parsed?.error) {
          friendlyMessage = `We ran into a data permission or connection issue (${parsed.operationType || 'sync'}). Please refresh or sign in again.`;
        }
      } catch {
        // Non-JSON error message
      }

      return (
        <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex items-center justify-center p-6 transition-colors duration-200">
          <div className="bh-bezel max-w-md w-full animate-view-enter">
            <div className="bh-card-shell rounded-[13px] overflow-hidden p-7 sm:p-8 text-center">
              <div className="w-12 h-12 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center mx-auto mb-5">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-bold text-[#0F172A] dark:text-[#F8FAFC] mb-2">
                Unable to load Blood Hub
              </h1>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed mb-6">
                {friendlyMessage}
              </p>
              <button
                type="button"
                onClick={this.handleReload}
                className="bh-btn-primary bh-btn-crimson inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg min-h-[44px]"
              >
                <RotateCcw className="w-4 h-4" />
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
