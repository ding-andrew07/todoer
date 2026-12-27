import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/tokens.css';
import './ui/base.css';
import { App } from './App.tsx';
import { startClient } from './data/index.ts';
import { keepAlertsGoing } from './pwa/alerts.ts';
import { startServiceWorker } from './pwa/updates.ts';
import { watchSignOut } from './shell/sign-out.ts';
import { watchKeyboard } from './ui/keyboard.ts';
import { applyTheme } from './ui/theme.ts';

applyTheme();
watchKeyboard();
startClient();
watchSignOut();
startServiceWorker();
keepAlertsGoing();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
