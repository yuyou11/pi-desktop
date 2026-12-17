import net from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS, configureNetwork } from '../src/agent/network';

const original = net.getDefaultAutoSelectFamilyAttemptTimeout();

afterEach(() => {
  net.setDefaultAutoSelectFamilyAttemptTimeout(original);
});

it('gives cold IPv4 connection attempts the same 2 s budget as the pi CLI', () => {
  expect(AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS).toBe(2_000);
  net.setDefaultAutoSelectFamilyAttemptTimeout(250);
  configureNetwork();
  expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(2_000);
});
