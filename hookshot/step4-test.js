const BASE = 'http://localhost:5001';
const RECEIVER = 'http://localhost:4000';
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

async function newUser(label) {
  const email = `step4-${label}-${Date.now()}@test.com`, password = 'Passw0rd!';
  await call('/api/auth/signup', { method: 'POST', body: { email, password } });
  const { data } = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  return data.token;
}

(async () => {
  const tokenA = await newUser('a');
  const tokenB = await newUser('b');

  // 1. A dead delivery for user A
  await call('/api/endpoints', { method: 'POST', token: tokenA, body: { url: `${RECEIVER}/fail` } });
  const ev = await call('/api/events', {
    method: 'POST', token: tokenA,
    headers: { 'Idempotency-Key': `step4-${Date.now()}` },
    body: { type: 'invoice.paid', data: { n: 1 } },
  });
  check(`event accepted (got ${ev.status})`, ev.status === 201);

  console.log('waiting for the delivery to become dead (needs the short-delay worker, about 1 minute)...');
  let original;
  for (let i = 0; i < 60; i++) {
    const r = await call(`/api/deliveries?eventId=${ev.data._id}`, { token: tokenA });
    original = r.data?.[0];
    if (original?.status === 'dead') break;
    await sleep(2000);
  }
  check('original delivery is dead', original?.status === 'dead');
  if (original?.status !== 'dead') {
    console.log('Start the worker with short delays first: $env:RETRY_BASE_DELAY_MS=1000; $env:RETRY_MAX_DELAY_MS=5000; npm run worker');
    return;
  }

  const attemptsBefore = (await call(`/api/deliveries/${original._id}/attempts`, { token: tokenA })).data;
  const deliveryBefore = (await call(`/api/deliveries/${original._id}`, { token: tokenA })).data;
  const url = `/api/deliveries/${original._id}/redeliver`;

  // 2. Validation
  const noKey = await call(url, { method: 'POST', token: tokenA });
  check(`no Idempotency-Key -> 400 (got ${noKey.status})`, noKey.status === 400);

  // 3. Redeliver with a key
  const key = `redeliver-${Date.now()}`;
  const first = await call(url, { method: 'POST', token: tokenA, headers: { 'Idempotency-Key': key } });
  const g2 = first.data;
  check(`redeliver -> 201 (got ${first.status})`, first.status === 201);
  check('new generation: sequence 2, pending, attemptCount 0',
    g2?.sequence === 2 && g2?.status === 'pending' && g2?.attemptCount === 0);
  check('same event and endpoint, different delivery id',
    g2?.eventId === original.eventId && g2?.endpointId === original.endpointId && g2?._id !== original._id);
  check('linked to the original (redeliveryOf)', g2?.redeliveryOf === original._id);

  // 4. The new delivery was queued: the worker should make an attempt
  let picked = false;
  for (let i = 0; i < 15; i++) {
    const r = await call(`/api/deliveries/${g2._id}`, { token: tokenA });
    if (r.data?.attemptCount >= 1) { picked = true; break; }
    await sleep(1000);
  }
  check('worker picked up the new delivery (attemptCount >= 1)', picked);

  // 5. The original is untouched
  const attemptsAfter = (await call(`/api/deliveries/${original._id}/attempts`, { token: tokenA })).data;
  const deliveryAfter = (await call(`/api/deliveries/${original._id}`, { token: tokenA })).data;
  check('original attempt history unchanged', JSON.stringify(attemptsBefore) === JSON.stringify(attemptsAfter));
  check('original delivery unchanged (still dead, same updatedAt)',
    deliveryAfter.status === 'dead' && deliveryAfter.updatedAt === deliveryBefore.updatedAt);

  // 6. Same key again: no new generation
  const repeat = await call(url, { method: 'POST', token: tokenA, headers: { 'Idempotency-Key': key } });
  check(`same key -> 200 with the same delivery (got ${repeat.status})`, repeat.status === 200 && repeat.data?._id === g2._id);
  let list = (await call(`/api/deliveries?eventId=${ev.data._id}`, { token: tokenA })).data;
  check(`still 2 deliveries for the event (got ${list.length})`, list.length === 2);

  // 7. Five simultaneous clicks with one new key: only one generation
  const key2 = `redeliver-${Date.now()}-b`;
  const burst = await Promise.all(Array.from({ length: 5 }, () =>
    call(url, { method: 'POST', token: tokenA, headers: { 'Idempotency-Key': key2 } })));
  const ids = new Set(burst.map((r) => r.data?._id));
  check(`5 simultaneous clicks, one key -> 1 delivery (got ${ids.size})`, ids.size === 1);
  check(`exactly one 201 among them (got ${burst.filter((r) => r.status === 201).length})`,
    burst.filter((r) => r.status === 201).length === 1);
  list = (await call(`/api/deliveries?eventId=${ev.data._id}`, { token: tokenA })).data;
  check(`3 deliveries for the event now (got ${list.length})`, list.length === 3);
  check('sequences are 1, 2, 3', list.map((d) => d.sequence).sort().join(',') === '1,2,3');

  // 8. Ownership
  const other = await call(url, { method: 'POST', token: tokenB, headers: { 'Idempotency-Key': `redeliver-${Date.now()}-c` } });
  check(`another user's delivery -> 404 (got ${other.status})`, other.status === 404);
  const missing = await call('/api/deliveries/000000000000000000000000/redeliver',
    { method: 'POST', token: tokenA, headers: { 'Idempotency-Key': `redeliver-${Date.now()}-d` } });
  check(`non-existent delivery -> 404 (got ${missing.status})`, missing.status === 404);
  list = (await call(`/api/deliveries?eventId=${ev.data._id}`, { token: tokenA })).data;
  check(`no new record created by the rejected requests (still ${list.length})`, list.length === 3);
})();