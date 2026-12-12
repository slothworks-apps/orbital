/**
 * What the server prints once it listens. Only a server someone started by
 * hand from a checkout prints the link that carries the API token:
 *
 * - headless (`ORBITAL_HEADLESS=1`): stdout is the journal, which other
 *   users may read;
 * - started by a desktop shell (`ORBITAL_PARENT_PID`): the shell reads the
 *   token from the data dir itself, and on Windows this output crosses out
 *   of WSL into the shell's logs (spec 2026-12-12-windows-and-linux-desktop-design).
 */
export function startupLines(o: {
  port: number;
  headless: boolean;
  desktopParent: boolean;
  /** Whether this server serves the web app itself (`ORBITAL_STATIC_DIR`). */
  servesWeb: boolean;
  devWebPort: number;
  apiToken: string;
}): string[] {
  if (o.headless) return [`orbital: listening on 127.0.0.1:${o.port}; orbital status for more`];
  const listening = `orbital server on http://127.0.0.1:${o.port}`;
  if (o.desktopParent) return [listening];
  // The link that sets the cookie: on this server when it serves the web app,
  // on vite's port in dev, where vite proxies `/api` here.
  const webOrigin = o.servesWeb ? `http://127.0.0.1:${o.port}` : `http://localhost:${o.devWebPort}`;
  return [listening, `orbital: open ${webOrigin}/api/auth?token=${o.apiToken}`];
}
