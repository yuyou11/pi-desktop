// Electron's utilityProcess runs Node 24, whose default 250 ms Happy Eyeballs attempt timeout
// can expire before the first IPv4 TCP connection to a distant endpoint (for example OpenCode Go)
// completes. pi's CLI raises this in configureHttpDispatcher, but its SDK entry does not run that
// setup, so the desktop agent host applies the same 2 s window before any model request.
import net from 'node:net';

export const AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_000;

export function configureNetwork(): void {
  net.setDefaultAutoSelectFamilyAttemptTimeout(AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS);
}
