const BASE = 'http://localhost:5001';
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
  const email = `step1-${Date.now()}@test.com`, password = 'Passw0rd!';
  await call('/api/auth/signup', { method: 'POST', body: { email, password } });
  const { data: login } = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  const token = login.token;

  await call('/api/endpoints', { method: 'POST', token, body: { url: 'http://localhost:4000/slow?ms=4000' } });

  const key = `step1-${Date.now()}`;
  const send = () => call('/api/events', {
    method: 'POST', token, headers: { 'Idempotency-Key': key },
    body: { type: 'invoice.paid', data: { amount: 100 } },
  });

  const t0 = Date.now();
  const first = await send();
  const elapsed = Date.now() - t0;
  check(`new event -> 201 (got ${first.status})`, first.status === 201);
  check(`did not wait for the 4s receiver (${elapsed}ms)`, elapsed < 1500);

  const second = await send();
  check(`same key -> 200 (got ${second.status})`, second.status === 200);

  await sleep(6000);
  const { data: deliveries } = await call(`/api/deliveries?eventId=${first.data._id}`, { token });
  check(`exactly one delivery (got ${deliveries.length})`, deliveries.length === 1);
  check(`status succeeded (got ${deliveries[0]?.status})`, deliveries[0]?.status === 'succeeded');
  check(`attemptCount 1 (got ${deliveries[0]?.attemptCount})`, deliveries[0]?.attemptCount === 1);
})();