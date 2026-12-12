import type { FastifyListenOptions } from 'fastify';

/**
 * The listening sockets systemd hands CodeWorks (socket activation). The socket units
 * deploy/systemd/codeworks-app.socket and codeworks-preview.socket hold 127.0.0.1:7600 and 7602 from boot, through every
 * restart and crash, so the ports are never free for another account on the box to take, and pass them to
 * codeworks.service as fds named `app` and `preview`. index.ts imports this module first, before anything can start a
 * child process.
 *
 * No child gets a copy of them. systemd passes them without close-on-exec, and a program that doesn't mark them hands
 * both to every child it starts (a long-lived one, such as the tmux server that outlives CodeWorks restarts on purpose,
 * would then keep the ports listening after CodeWorks and its socket units stop). But Node marks every fd it inherited
 * close-on-exec when it starts, before any JavaScript runs (libuv's uv_disable_stdio_inheritance()), as sd_listen_fds(3)
 * would. test/systemdSockets.test.ts checks that for every way CodeWorks and its libraries start children.
 */

/** systemd passes its sockets from fd 3 on (SD_LISTEN_FDS_START in sd_listen_fds(3)). */
export const LISTEN_FDS_START = 3;

/**
 * The sockets systemd passed this process, by name, read as sd_listen_fds_with_names(3) does: only when LISTEN_PID is
 * this process (a child that inherited the variables must not take its parent's sockets), fds 3, 4, … in order, the names
 * from LISTEN_FDNAMES. The variables go either way, LISTEN_PIDFDID too (systemd 259 sets it as well; Node can't read its
 * own pidfd, so LISTEN_PID is the check), so no child CodeWorks starts believes it was given sockets. Empty when
 * CodeWorks was started any other way (tests, e2e, a copy started by hand): it then binds its host and port itself.
 */
export function takeListenFds(env: NodeJS.ProcessEnv = process.env, pid = process.pid): Map<string, number> {
  const { LISTEN_PID: forPid, LISTEN_FDS: count, LISTEN_FDNAMES: names } = env;
  for (const k of ['LISTEN_PID', 'LISTEN_FDS', 'LISTEN_FDNAMES', 'LISTEN_PIDFDID']) delete env[k];
  const fds = new Map<string, number>();
  if (forPid !== String(pid) || !count || !/^[1-9]\d{0,3}$/.test(count)) return fds;
  const n = Number(count);
  const list = names === undefined ? Array.from({ length: n }, () => 'unknown') : names.split(':');
  // As sd_listen_fds_with_names(3): names that don't match the sockets are a broken unit, not something to guess around.
  if (list.length !== n) throw new Error(`systemd passed ${n} sockets but ${list.length} names (LISTEN_FDNAMES=${names})`);
  list.forEach((name, i) => fds.set(name, LISTEN_FDS_START + i));
  return fds;
}

/** The sockets systemd passed this process, by name (empty when it wasn't started by systemd with sockets). */
export const systemdSockets = takeListenFds();

/**
 * How index.ts listens on the app port: on the socket systemd passed as `app`, which keeps listening while CodeWorks
 * restarts, or, started any other way, on host:port itself as before. The host is given either way: with Fastify's
 * default, 'localhost', it would also bind [::1] by itself, outside systemd's socket. Fastify hands these options to
 * net.Server.listen, which takes an fd ahead of a host and port (Fastify's own type has no `fd`).
 */
export function appListenOptions(sockets: ReadonlyMap<string, number>, host: string, port: number): FastifyListenOptions {
  const fd = sockets.get('app');
  return fd === undefined ? { host, port } : ({ fd, host } as FastifyListenOptions);
}

/** The preview proxy's socket, when systemd passed one as `preview` (plugins.ts); undefined: it binds its own port. */
export function previewListenFd(sockets: ReadonlyMap<string, number>): number | undefined {
  return sockets.get('preview');
}
