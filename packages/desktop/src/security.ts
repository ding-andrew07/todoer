import { app, session, shell } from 'electron';

/** Links that may leave the app. Anything else, such as file: or a custom scheme, could start a program. */
export function isExternalLink(url: string): boolean {
  return URL.canParse(url) && ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol);
}

/** A web socket counts as its page's origin; the dev version is told about changes through one. */
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url.replace(/^ws/, 'http')).origin : '');

/** Keeps every window on the local server, and everything but the local server out of the windows. */
export function lockDown(origin: string, token: string): void {
  const { defaultSession } = session;
  defaultSession.webRequest.onBeforeRequest(({ url }, done) => {
    const { protocol } = new URL(url);
    done({ cancel: originOf(url) !== origin && !['data:', 'blob:', 'devtools:'].includes(protocol) });
  });
  // The window signs in with the token this way, so the page itself never sees it.
  defaultSession.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, done) => {
    done({ requestHeaders: originOf(url) === origin ? { ...requestHeaders, Authorization: `Bearer ${token}` } : requestHeaders });
  });
  const allowed = (permission: string, from: string): boolean => permission === 'clipboard-sanitized-write' && originOf(from) === origin;
  defaultSession.setPermissionRequestHandler((contents, permission, done) => done(allowed(permission, contents.getURL())));
  defaultSession.setPermissionCheckHandler((_contents, permission, from) => allowed(permission, from));

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (originOf(url) === origin) contents.loadURL(url).catch(() => {});
      else if (isExternalLink(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    const guard = (event: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
      if (originOf(event.url) === origin) return;
      event.preventDefault();
      if (event.isMainFrame && isExternalLink(event.url)) void shell.openExternal(event.url);
    };
    contents.on('will-frame-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}
