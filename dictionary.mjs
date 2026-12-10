import {routes} from './api.mjs';

const CACHEABLE = new Set(['searchWord', 'searchRoot', 'searchPie', 'wordDetails', 'wordRoots', 'wordStructure', 'sentences', 'sentenceCount', 'tree', 'treeClassification', 'treePie', 'treeRoots', 'treeWords', 'rootList']);

export function createDictionaryCache({storage, upstream, clock = Date.now, ttl = 300000}) {
  const pending = new Map();
  return async function(name, params, session) {
    if (!CACHEABLE.has(name)) return upstream(routes[name][0], params, session);
    const scope = session.user ? `user:${session.user.id}` : 'public';
    const key = JSON.stringify(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)));
    let cached;
    try { cached = await storage.getLookup(scope, name, key); }
    catch { console.error('Dictionary cache read failed'); }
    if (cached && cached.expiresAt > clock()) return cached.result;
    const identity = JSON.stringify([scope, name, key]);
    if (pending.has(identity)) return pending.get(identity);
    if (pending.size >= 128) return upstream(routes[name][0], params, session);
    const request = (async () => {
      const expiresAt = clock() + ttl;
      const result = await upstream(routes[name][0], params, session);
      if (Number(result.status) === 200 && expiresAt > clock()) {
        try { await storage.putLookup(scope, name, key, result, expiresAt); }
        catch { console.error('Dictionary cache write failed'); }
      }
      return result;
    })();
    pending.set(identity, request);
    try { return await request; } finally { pending.delete(identity); }
  };
}
