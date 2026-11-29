// This report describes actual returned data. It never fabricates metrics,
// citations, timestamps, a transaction, or independent settlement verification.
export function evidenceLens(result, {now = Date.now()} = {}) {
  const brief = result.brief;
  const objects = [brief, brief?.metadata, brief?.meta].filter(x=>x && typeof x === 'object');
  const keys = ['asOf','as_of','generatedAt','generated_at','updatedAt','timestamp'];
  const rawTime = objects.flatMap(o=>keys.map(k=>o[k])).find(v=>typeof v === 'string' && Number.isFinite(Date.parse(v)));
  const timestamp = rawTime ? new Date(rawTime).toISOString() : null;
  const ageSeconds = timestamp ? Math.round((now-Date.parse(timestamp))/1000) : null;
  const freshness = ageSeconds === null ? 'unknown' : ageSeconds < -300 ? 'future_timestamp' : ageSeconds > 86400 ? 'stale' : 'within_24_hours';
  const metrics = [], citations = new Set();
  function walk(value, key, depth) {
    if (depth > 5 || metrics.length >= 40) return;
    if (value && typeof value === 'object') {
      for (const [k,v] of Object.entries(value).slice(0,50)) walk(v, key ? `${key}.${k}` : k, depth+1);
    } else {
      if (typeof value === 'string' && /^https?:\/\//.test(value)) {try {const u=new URL(value); if(['http:','https:'].includes(u.protocol))citations.add(u.href);}catch{}}
      if (['number','boolean'].includes(typeof value)) metrics.push({path:key, value});
    }
  }
  walk(brief,'',0);
  const gaps = [];
  if (!timestamp) gaps.push('No recognizable provider timestamp was supplied.');
  if (freshness === 'stale') gaps.push('The recognizable provider timestamp is over24hours old.');
  if (freshness === 'future_timestamp') gaps.push('Provider timestamp is more than5minutes in the future.');
  if (!citations.size) gaps.push('No explicit source URLs were found within the bounded evidence scan.');
  if (result.payment && !result.payment.transaction) gaps.push('The response did not expose a usable payment transaction hash; reconcile the original authorization.');
  return {source:{url:result.source,retrievedAt:result.retrievedAt,providerTimestamp:timestamp,ageSeconds,freshness},
    payment:result.payment, evidence:{metrics,citationUrls:[...citations].slice(0,30)},gaps,
    settlementMeaning:'A provider receipt is not independent on-chain verification.',brief};
}
