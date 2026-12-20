const readline = require('node:readline/promises');
const BASE = 'http://localhost:5001';
const check = (label, ok) => console.log(ok ? 'PASS' : 'FAIL', '-', label);

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
}

(async () => {
  const stamp = Date.now();
  const email = `step5-${stamp}@test.com`, password = 'Passw0rd!';
  const verify = (b) => call('/api/auth/verify-email', { method: 'POST', body: b });

  // 1. Signup sends the email
  const signup = await call('/api/auth/signup', { method: 'POST', body: { email, password } });
  check(`signup -> 201 (got ${signup.status})`, signup.status === 201);
  check(`signup reports emailSent (got ${signup.data?.emailSent})`, typeof signup.data?.emailSent === 'boolean');
  console.log('Look in the API terminal for the "[mail] preview" link (or your Ethereal inbox) to read the code.\n');

  // 2. Bad requests are rejected
  const wrong = await verify({ email, code: '000000' });
  check(`wrong code -> 400 (got ${wrong.status})`, wrong.status === 400);
  const missing = await verify({ email });
  check(`missing code -> 400 (got ${missing.status})`, missing.status === 400);
  const inject = await verify({ email: { $ne: null }, code: '123456' });
  check(`object instead of an email -> 400 (got ${inject.status})`, inject.status === 400);
  const unknown = await verify({ email: `nobody-${stamp}@test.com`, code: '123456' });
  check('unknown email gets the same 400 and message as a wrong code',
    unknown.status === 400 && unknown.data?.error === wrong.data?.error);

  // 3. The real code from the email
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const code = (await rl.question('Paste the 6-digit code from the email: ')).trim();
  rl.close();

  const good = await verify({ email, code });
  check(`correct code -> 200 (got ${good.status})`, good.status === 200);
  const again = await verify({ email, code });
  check(`the same code again -> 400, single use (got ${again.status})`, again.status === 400);

  // 4. Task 3 behaviour is preserved: unverified users still work
  const email2 = `step5-unverified-${stamp}@test.com`;
  await call('/api/auth/signup', { method: 'POST', body: { email: email2, password } });
  const login = await call('/api/auth/login', { method: 'POST', body: { email: email2, password } });
  check(`unverified user can log in (got ${login.status})`, login.status === 200 && !!login.data?.token);
  const eps = await call('/api/endpoints', { token: login.data?.token });
  check(`and can use protected routes (got ${eps.status})`, eps.status === 200);

  // 5. Resend never reveals whether an account exists
  const r1 = await call('/api/auth/resend-verification', { method: 'POST', body: { email: email2 } });
  const r2 = await call('/api/auth/resend-verification', { method: 'POST', body: { email: `nobody-${stamp}@test.com` } });
  check('resend: existing and unknown emails get the identical answer',
    r1.status === 200 && r2.status === 200 && r1.data?.message === r2.data?.message);

  // 6. Guessing is rate limited
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const r = await verify({ email: `ratelimit-${stamp}@test.com`, code: '000000' });
    statuses.push(r.status);
    if (r.status === 429) check('the 429 carries a Retry-After header', !!r.headers.get('retry-after'));
  }
  check(`6 quick wrong attempts: 400 x5 then 429 (got ${statuses.join(', ')})`,
    statuses.slice(0, 5).every((s) => s === 400) && statuses[5] === 429);
})();