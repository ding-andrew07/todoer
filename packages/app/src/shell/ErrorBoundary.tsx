import { Component } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../ui/index.ts';
import css from './ErrorBoundary.module.css';

interface Props {
  children: ReactNode;
  /** Label and action of a second button, for something that can also just be closed. */
  onDismiss?: () => void;
}

/** Keeps a broken screen or dialog from taking the rest of the app with it. */
export class ErrorBoundary extends Component<Props, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error: error ?? new Error('Unknown error') };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div role="alert" className={css.error}>
        <strong>Something went wrong here</strong>
        <span>Your tasks are safe. {error instanceof Error ? error.message : String(error)}</span>
        <div>
          <Button onClick={() => this.setState({ error: null })}>Try again</Button>
          {this.props.onDismiss && <Button variant="quiet" onClick={this.props.onDismiss}>Close</Button>}
        </div>
      </div>
    );
  }
}
