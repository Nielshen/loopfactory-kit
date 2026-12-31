/**
 * The reads and writes the screens use, each over `useResource` and the
 * one client: no screen calls `fetch`, and none holds data of its own.
 * Each hook names its route once, so its key and its loader cannot differ.
 * `enabled: false` reads nothing (a feature the session lacks) and stays
 * `loading`.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { keyOf, type ReadRoute, type Snapshot } from '@/api/cache';
import { actionKey, type Result } from '@/api/client';
import type * as A from '@/api/gen';
import { compareSeq, readMark } from '@/api/pulse';
import type { OptionsArg } from '@/api/routes';
import { useResource } from '@/api/use-resource';
import { ownerOf, type SecretRecord } from '@/lib/secret-log';
import { useRuntime } from '@/runtime';

export function useSession(): Snapshot<A.Session> {
  const { client } = useRuntime();
  return useResource(keyOf('session'), (context) => client.request('session', context));
}

export function useGlance(enabled = true): Snapshot<A.Glance> {
  const { client } = useRuntime();
  return useResource(enabled ? keyOf('glance') : null, (context) => client.request('glance', context));
}

export function useOffen(enabled = true): Snapshot<A.OffenPage> {
  const { client } = useRuntime();
  return useResource(enabled ? keyOf('offen') : null, (context) => client.request('offen', context));
}

export function useChannels(enabled = true): Snapshot<A.ChannelList> {
  const { client } = useRuntime();
  return useResource(enabled ? keyOf('chat.channels') : null, (context) => client.request('chat.channels', context));
}

export function useMessages(id: string): Snapshot<A.MessagePage> {
  const { client } = useRuntime();
  return useResource(keyOf('chat.messages', { params: { id } }), (context) => client.request('chat.messages', { params: { id }, ...context }));
}

export function useProjects(enabled = true): Snapshot<A.ProjectList> {
  const { client } = useRuntime();
  return useResource(enabled ? keyOf('projects') : null, (context) => client.request('projects', context));
}

export function useProject(id: string): Snapshot<A.Project> {
  const { client } = useRuntime();
  return useResource(keyOf('project', { params: { id } }), (context) => client.request('project', { params: { id }, ...context }));
}

export function useMonitoring(id: string, query: A.MonitoringQuery): Snapshot<A.Monitoring> {
  const { client } = useRuntime();
  return useResource(keyOf('monitoring', { params: { id }, query }), (context) =>
    client.request('monitoring', { params: { id }, query, ...context }),
  );
}

export function useDeployments(id: string): Snapshot<A.DeploymentPage> {
  const { client } = useRuntime();
  return useResource(keyOf('deployments', { params: { id } }), (context) => client.request('deployments', { params: { id }, ...context }));
}

/** Which secrets an app asks for in one environment, and which are set; reads nothing without a query. */
export function useSecrets(query: A.SecretsQuery | null): Snapshot<A.SecretList> {
  const { client } = useRuntime();
  return useResource(query === null ? null : keyOf('secrets.list', { query }), (context) =>
    query === null ? Promise.reject(new Error('no app to ask for')) : client.request('secrets.list', { query, ...context }),
  );
}

/** "Erneut versuchen": loads a resource again that a screen watches, as its hook names it. */
export function useRetry(): <K extends ReadRoute>(route: K, ...options: OptionsArg<K>) => void {
  const { cache } = useRuntime();
  return useCallback(
    <K extends ReadRoute>(route: K, ...options: OptionsArg<K>) => {
      const key = keyOf(route, ...options);
      if (key !== null) cache.invalidate(key.url);
    },
    [cache],
  );
}

/** Whether the session lists `feature`: a screen without a source is not shown. */
export function hasFeature(session: A.Session | undefined, feature: string): boolean {
  return session?.features.includes(feature) ?? false;
}

/** Whether the session's permissions name `permission`; for hiding only, the server decides. */
export function allows(session: A.Session | undefined, permission: string): boolean {
  return session?.permissions.includes(permission) ?? false;
}

/**
 * Done, Ignorieren or a quick answer on an Offen item: it leaves the list at
 * once and comes back when the write fails.
 */
export function useOffenAction(): (item: A.BallItem, action: A.OffenAction, choice?: string) => Promise<Result<A.OffenActionAccepted>> {
  const { client, cache } = useRuntime();
  return useCallback(
    (item, action, choice) => {
      const body: A.OffenActionRequest = choice === undefined ? { action } : { action, choice };
      const write = () => client.request('offen.action', { params: { id: item.id }, body, key: actionKey() });
      const key = keyOf('offen');
      if (key === null) return write();
      return cache.mutate(key, (page) => ({ ...page, items: page.items.filter((other) => other.id !== item.id) }), write);
    },
    [client, cache],
  );
}

/**
 * Sets a value of an app's own secret. The client sends it once and never
 * again by itself, and no cache holds it: the caller drops the value.
 */
export function useSetSecret(): (body: A.SecretSetRequest) => Promise<Result<A.SecretSet>> {
  const { client } = useRuntime();
  return useCallback((body) => client.request('secrets.set', { body }), [client]);
}

/** What this tab knows of the secrets the session's user set from it. */
export function useSecretRecord(session: A.Session | undefined): SecretRecord {
  const { secretLog } = useRuntime();
  const owner = session === undefined ? undefined : ownerOf(session);
  return useSyncExternalStore(secretLog.subscribe, () => secretLog.read(owner));
}

/** Mine first, then others', each oldest first, then by id: the server's order. */
function offenOrder(a: A.BallItem, b: A.BallItem): number {
  if (a.mine !== b.mine) return a.mine ? -1 : 1;
  // As instants: RFC 3339 texts of one instant can differ ("…:00Z", "…:00.000Z").
  const byTime = (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0);
  return byTime !== 0 ? byTime : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether the page is visible; changes with `visibilitychange`. */
function useVisible(): boolean {
  return useSyncExternalStore(
    (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
    () => document.visibilityState !== 'hidden',
  );
}

/**
 * Rückgängig on an action the server accepted: the item is back at
 * once, in its place, and leaves again when the write fails.
 */
export function useOffenUndo(): (item: A.BallItem, actionId: string) => Promise<Result<A.OffenActionAccepted>> {
  const { client, cache } = useRuntime();
  return useCallback(
    (item, actionId) => {
      const write = () => client.request('offen.undo', { params: { id: item.id, actionId } });
      const key = keyOf('offen');
      if (key === null) return write();
      return cache.mutate(
        key,
        (page) => (page.items.some((other) => other.id === item.id) ? page : { ...page, items: [...page.items, item].sort(offenOrder) }),
        write,
      );
    },
    [client, cache],
  );
}

/**
 * Keeps a channel's messages current: reloads them when the channel's
 * `lastSeq` (which the pulse moves) is past the newest one shown, and sets
 * the read mark to what was shown while the tab is visible.
 */
export function useChannelSync(channel: A.Channel, page: A.MessagePage | undefined): void {
  const { client, cache } = useRuntime();
  const shown = page === undefined ? undefined : readMark(page);
  const lastSeq = channel.lastSeq;
  const loaded = page !== undefined;
  useEffect(() => {
    if (!loaded || lastSeq === undefined || (shown !== undefined && compareSeq(lastSeq, shown) <= 0)) return;
    const key = keyOf('chat.messages', { params: { id: channel.id } });
    if (key !== null) cache.invalidate(key.url);
  }, [cache, channel.id, lastSeq, shown, loaded]);
  const readSeq = channel.readSeq;
  // Read when it can be seen: a tab that comes back to the front sets the mark then.
  const visible = useVisible();
  useEffect(() => {
    if (shown === undefined || (readSeq !== undefined && compareSeq(shown, readSeq) <= 0)) return;
    if (!visible) return;
    void client.request('chat.read', { params: { id: channel.id }, body: { seq: shown } }).then((result) => {
      if (result.ok) cache.invalidate('/api/v1/chat/channels');
    });
  }, [client, cache, channel.id, shown, readSeq, visible]);
}

/** Sends a message to a channel and reloads the channel's messages. */
export function useSend(): (channel: string, request: A.SendMessageRequest, key?: string) => Promise<Result<A.Message>> {
  const { client, cache } = useRuntime();
  return useCallback(
    async (channel, request, idempotencyKey = actionKey()) => {
      const result = await client.request('chat.send', { params: { id: channel }, body: request, key: idempotencyKey });
      const key = keyOf('chat.messages', { params: { id: channel } });
      // Sent, or no answer: the server may have stored it all the same.
      if (key !== null && (result.ok || result.status === 0)) cache.invalidate(key.url);
      return result;
    },
    [client, cache],
  );
}
