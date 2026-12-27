import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { client } from '../data/index.ts';
import { resumeAlerts } from '../pwa/alerts.ts';
import { Button, Dialog } from '../ui/index.ts';
import { openCustom } from './dialogs.ts';
import css from './SignIn.module.css';

const MESSAGES = {
  wrong: 'That is not the right password.',
  wait: 'Too many attempts. Wait a minute and try again.',
  offline: 'The server does not answer.',
};

/** Asks for the password (TODOER_TOKEN) a remote server was set up with. The desktop app never needs it. */
export function SignIn({ onDone }: { onDone?: () => void }): ReactNode {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    const result = await client.signIn(token.trim());
    setBusy(false);
    if (result === 'ok') {
      resumeAlerts();
      onDone?.();
    } else setProblem(MESSAGES[result]);
  };
  return (
    <form className={css.form} onSubmit={(event) => void submit(event)}>
      <h1>Sign in to Todoer</h1>
      <label>
        Password
        <input
          type="password" autoComplete="current-password" data-autofocus="" value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <Button type="submit" variant="primary" disabled={busy || token.trim() === ''}>Sign in</Button>
    </form>
  );
}

export function openSignIn(): void {
  openCustom((close) => <Dialog label="Sign in" onClose={close} width={380}><SignIn onDone={close} /></Dialog>);
}
