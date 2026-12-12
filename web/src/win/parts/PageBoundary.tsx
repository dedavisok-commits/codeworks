import { Component, type ReactNode } from 'react';
import { Button, Text } from '@fluentui/react-components';

/** A page that crashes shows what happened and a Reload button, never a blank screen. */
export default class PageBoundary extends Component<{ children: ReactNode; name: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error(`[${this.props.name}]`, error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24 }}>
        <div style={{ display: 'grid', gap: 10, justifyItems: 'center', maxWidth: 900, textAlign: 'center' }}>
          <Text size={500} weight="semibold">Something went wrong on {this.props.name}</Text>
          <Text font="monospace" style={{ color: '#dc2626' }}>{this.state.error.message}</Text>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="primary" onClick={() => location.reload()}>Reload</Button>
            <Button onClick={() => this.setState({ error: null })}>Try again</Button>
          </div>
        </div>
      </div>
    );
  }
}
