import { Component, type ReactNode } from "react";
import { renewFailedLazy } from "../../lib/lazy";

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Drawn in the children's place once they threw; `retry` draws them again. */
  fallback: (retry: () => void) => ReactNode;
  /** What the children draw: they get another try when it changes. */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  hasFailed: boolean;
  resetKey: unknown;
}

/** Keeps a part that cannot be drawn from taking the window with it: React unmounts everything on an error nothing catches. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasFailed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasFailed: true };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: ErrorBoundaryState): Partial<ErrorBoundaryState> | null {
    return props.resetKey === state.resetKey ? null : { hasFailed: false, resetKey: props.resetKey };
  }

  componentDidCatch() {
    renewFailedLazy();
  }

  render() {
    return this.state.hasFailed ? this.props.fallback(() => this.setState({ hasFailed: false })) : this.props.children;
  }
}
