import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Button, Dialog, Popover } from '../ui/index.ts';
import { DatePicker } from '../quickadd/DatePicker.tsx';
import { keptUnder } from '../quickadd/kept.ts';
import { QuickAdd } from '../quickadd/QuickAdd.tsx';
import { ProjectEditor } from '../screens/ProjectEditor.tsx';
import { Search } from '../screens/Search.tsx';
import { Settings } from '../screens/Settings.tsx';
import { closeDialog, getDialogs, openQuickAdd, subscribeDialogs } from './dialogs.ts';
import type { ConfirmOptions, OpenDialog } from './dialogs.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { ShortcutHelp } from './ShortcutHelp.tsx';
import css from './DialogHost.module.css';

const KEPT = 'dialog ';

/** Opens Quick Add again when the window was reloaded with text in it. */
export function reopenQuickAdd(): void {
  const [props] = keptUnder(KEPT) as Parameters<typeof openQuickAdd>[0][];
  if (props) openQuickAdd(props);
}

/** Shows whatever dialogs.ts has open. Rendered once, by the shell. */
export function DialogHost(): ReactNode {
  const dialogs = useSyncExternalStore(subscribeDialogs, getDialogs);
  return dialogs.map(({ id, dialog }) => (
    <ErrorBoundary key={id} onDismiss={() => closeDialog(id)}>
      {render(dialog, () => closeDialog(id))}
    </ErrorBoundary>
  ));
}

function render(dialog: OpenDialog, close: () => void): ReactNode {
  switch (dialog.name) {
    case 'quickAdd':
      return <QuickAdd {...dialog.props} keepAs={{ id: `${KEPT}${dialog.props.taskId ?? ''}`, editor: dialog.props }} onClose={close} />;
    case 'search': return <Search {...dialog.props} onClose={close} />;
    case 'projectEditor': return <ProjectEditor {...dialog.props} onClose={close} />;
    case 'settings': return <Settings {...dialog.props} onClose={close} />;
    case 'datePicker':
      return (
        <Popover anchor={dialog.anchor} onClose={close} width={250} label={dialog.props.kind === 'due' ? 'Date' : 'Deadline'}>
          <DatePicker {...dialog.props} onClose={close} />
        </Popover>
      );
    case 'shortcuts': return <ShortcutHelp onClose={close} />;
    case 'confirm': {
      const answer = (yes: boolean): void => {
        close();
        dialog.answer(yes);
      };
      return <Confirm {...dialog.props} onAnswer={answer} />;
    }
    case 'custom': return dialog.render(close);
    // Register new dialogs here and in OpenDialog (dialogs.ts).
  }
}

function Confirm({ title, body, confirmLabel, cancelLabel = 'Cancel', danger, onAnswer }: ConfirmOptions & { onAnswer: (yes: boolean) => void }): ReactNode {
  return (
    <Dialog label={title} onClose={() => onAnswer(false)} width={420} className={css.confirm}>
      <h2>{title}</h2>
      {body && <p>{body}</p>}
      <div className={css.buttons}>
        <Button onClick={() => onAnswer(false)}>{cancelLabel}</Button>
        <Button data-autofocus="" variant={danger ? 'danger' : 'primary'} onClick={() => onAnswer(true)}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
}
