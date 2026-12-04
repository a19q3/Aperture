/**
 * Proxy-aware fetch for Node.
 *
 * This machine reaches the public internet through an HTTP proxy advertised in
 * HTTPS_PROXY / HTTP_PROXY, with NO_PROXY covering localhost. Node's built-in
 * fetch ignores those variables, so anything that talks to a public host (the
 * Nervos faucet, for example) must install this dispatcher first.
 *
 * `EnvHttpProxyAgent` honours HTTP_PROXY, HTTPS_PROXY and NO_PROXY, so calls to
 * the local Fiber nodes and the local CKB dev chain keep bypassing the proxy.
 */
import { EnvHttpProxyAgent, setGlobalDispatcher, getGlobalDispatcher } from 'undici';

let installed = false;

export function installProxyFromEnv(): void {
  if (installed) return;
  installed = true;
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY;
  if (!proxy) return;
  const agent = new EnvHttpProxyAgent();
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  // Keep a reference so the agent is not garbage collected.
  (globalThis as Record<string, unknown>).__apertureDispatcher = { agent, previous };
}

/** True when outbound traffic is expected to go through a proxy. */
export function hasProxy(): boolean {
  return Boolean(process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY);
}
