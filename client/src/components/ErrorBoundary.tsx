import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  title?: string;
}
interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-river-900 p-6 text-center text-white">
          <div className="glass max-w-md rounded-3xl p-6">
            <h2 className="font-display text-2xl font-bold">{this.props.title ?? 'Ôi, có lỗi xảy ra 😵'}</h2>
            <p className="mt-2 text-sm text-white/70">{this.state.error.message}</p>
            <button
              className="mt-5 rounded-full bg-duck-400 px-5 py-2.5 font-bold text-slate-900 hover:bg-duck-300"
              onClick={() => window.location.reload()}
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
