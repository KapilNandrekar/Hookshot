const BASE = 'http://localhost:5001';
const RECEIVER = 'http://localhost:4000';
const TOTAL = 50, BATCH = 20, GAP_MS = 61_000;   // inbound limiter: 20 events/min per user
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (label, ok) => console.log(ok ? 'PASS' : 'FAIL', '-', label);

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

(async () => {
  const email = `step3-${Date.now()}@test.com`, password = 'Passw0rd!';
  await call('/api/auth/signup', { method: 'POST', body: { email, password } });
  const { data: login } = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  const token = login.token;

  await fetch(`${RECEIVER}/reset/a`, { method: 'POST' });
  await fetch(`${RECEIVER}/reset/b`, { method: 'POST' });

  const a = await call('/api/endpoints', { method: 'POST', token, body: { url: `${RECEIVER}/count/a` } });
  const b = await call('/api/endpoints', { method: 'POST', token, body: { url: `${RECEIVER}/count/b` } });
  const pa = await call(`/api/endpoints/${a.data._id}`, { method: 'PATCH', token, body: { maxRps: 5 } });
  const pb = await call(`/api/endpoints/${b.data._id}`, { method: 'PATCH', token, body: { maxRps: 2 } });
  check('maxRps set: A=5, B=2', pa.status === 200 && pb.status === 200 && pa.data.maxRps === 5 && pb.data.maxRps === 2);

  const bad = await call(`/api/endpoints/${a.data._id}`, { method: 'PATCH', token, body: { maxRps: 0 } });
  check(`maxRps 0 rejected with 400 (got ${bad.status})`, bad.status === 400);

  let sent = 0, created = 0;
  while (sent < TOTAL) {
    const n = Math.min(BATCH, TOTAL - sent);
    const results = await Promise.all(Array.from({ length: n }, (_, i) =>
      call('/api/events', {
        method: 'POST', token,
        headers: { 'Idempotency-Key': `step3-${Date.now()}-${sent + i}` },
        body: { type: 'invoice.paid', data: { n: sent + i } },
      })));
    created += results.filter((r) => r.status === 201).length;
    sent += n;
    console.log(`sent ${sent}/${TOTAL}`);
    if (sent < TOTAL) await sleep(GAP_MS);
  }
  check(`all ${TOTAL} events accepted with 201 (got ${created})`, created === TOTAL);

  // Wait until every delivery has finished (B is the slowest: 2 per second)
  let deliveries = [];
  for (let i = 0; i < 60; i++) {
    const r = await call('/api/deliveries?limit=200', { token });
    deliveries = r.data || [];
    if (deliveries.length === TOTAL * 2 && deliveries.every((d) => d.status === 'succeeded')) break;
    await sleep(2000);
  }

  const sa = await (await fetch(`${RECEIVER}/stats/a`)).json();
  const sb = await (await fetch(`${RECEIVER}/stats/b`)).json();

  check(`A received ${TOTAL} requests (got ${sa.total})`, sa.total === TOTAL);
  check(`A max per 1-second window <= 5 (got ${sa.maxPerFixedWindow})`, sa.maxPerFixedWindow <= 5);
  check(`B received ${TOTAL} requests (got ${sb.total})`, sb.total === TOTAL);
  check(`B max per 1-second window <= 2 (got ${sb.maxPerFixedWindow})`, sb.maxPerFixedWindow <= 2);
  check(`all ${TOTAL * 2} deliveries succeeded`, deliveries.length === TOTAL * 2 && deliveries.every((d) => d.status === 'succeeded'));
  check('pacing delays did not count as attempts (every attemptCount is 1)', deliveries.every((d) => d.attemptCount === 1));

  const att = await call(`/api/deliveries/${deliveries[0]._id}/attempts`, { token });
  check(`a paced delivery has exactly 1 attempt record (got ${att.data?.length})`, att.data?.length === 1);

  console.log('A requests per window:', sa.windows.join(', '));
  console.log('B requests per window:', sb.windows.join(', '));
})();