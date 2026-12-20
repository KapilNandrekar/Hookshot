require('dotenv').config();
const { io } = require('socket.io-client');
const jwt = require('jsonwebtoken');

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

function connect(auth) {
  return new Promise((resolve) => {
    const socket = io(BASE, { auth, reconnection: false, transports: ['websocket'] });
    socket.on('connect', () => resolve({ socket }));
    socket.on('connect_error', (err) => resolve({ error: err.message }));
  });
}

async function newUser(label, stamp) {
  const email = `step6-${label}-${stamp}@test.com`, password = 'Passw0rd!';
  await call('/api/auth/signup', { method: 'POST', body: { email, password } });
  const { data } = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  const id = JSON.parse(Buffer.from(data.token.split('.')[1], 'base64url').toString()).id;
  return { token: data.token, id };
}

(async () => {
  const stamp = Date.now();
  const A = await newUser('a', stamp);
  const B = await newUser('b', stamp);

  // 1. Sockets without a valid JWT are rejected
  const none = await connect({});
  check(`no token is rejected (${none.error})`, none.error === 'Authentication required.');
  const junk = await connect({ token: 'not-a-real-token' });
  check(`garbage token is rejected (${junk.error})`, junk.error === 'Invalid or expired token.');
  const forged = await connect({ token: jwt.sign({ id: A.id }, 'some-other-secret', { expiresIn: '15m' }) });
  check(`token signed with the wrong secret is rejected (${forged.error})`, forged.error === 'Invalid or expired token.');

  // 2. A socket is disconnected when its token expires
  const shortToken = jwt.sign({ id: A.id }, process.env.JWT_SECRET, { expiresIn: 3 });
  const short = await connect({ token: shortToken });
  const closed = short.socket
    ? await new Promise((resolve) => { short.socket.on('disconnect', () => resolve(true)); setTimeout(() => resolve(false), 7000); })
    : false;
  check('a socket is disconnected when its token expires', closed);

  // 3. Valid sockets: A, B, and a client that lies about who it is
  const a = await connect({ token: A.token });
  const b = await connect({ token: B.token });
  const liar = await connect({ token: A.token, userId: B.id });      // fake userId in the handshake
  check('valid tokens connect', !!a.socket && !!b.socket && !!liar.socket);
  a.socket.emit('join', `tenant:${B.id}`);                           // A tries to join B's room

  const got = { a: [], b: [], liar: [] };
  a.socket.on('delivery:update', (d) => got.a.push(d));
  b.socket.on('delivery:update', (d) => got.b.push(d));
  liar.socket.on('delivery:update', (d) => got.liar.push(d));

  // 4. Both users get an endpoint and trigger a delivery
  await call('/api/endpoints', { method: 'POST', token: A.token, body: { url: `${RECEIVER}/ok` } });
  await call('/api/endpoints', { method: 'POST', token: B.token, body: { url: `${RECEIVER}/ok` } });
  await call('/api/events', { method: 'POST', token: A.token, headers: { 'Idempotency-Key': `s6a-${stamp}` }, body: { type: 'invoice.paid', data: { who: 'A' } } });
  await call('/api/events', { method: 'POST', token: B.token, headers: { 'Idempotency-Key': `s6b-${stamp}` }, body: { type: 'invoice.paid', data: { who: 'B' } } });
  await sleep(3000);

  // 5. Each user only received their own deliveries
  const dA = (await call('/api/deliveries', { token: A.token })).data;
  const dB = (await call('/api/deliveries', { token: B.token })).data;
  const idsA = new Set(dA.map((d) => d._id));
  const idsB = new Set(dB.map((d) => d._id));

  check('A received an update for its own delivery', got.a.some((u) => idsA.has(u._id)));
  check('A received nothing that belongs to B', got.a.every((u) => idsA.has(u._id)));
  check('B received an update for its own delivery', got.b.some((u) => idsB.has(u._id)));
  check('B received nothing that belongs to A', got.b.every((u) => idsB.has(u._id)));
  check('the client with a fake userId and a "join" attempt only got A\'s updates',
    got.liar.length > 0 && got.liar.every((u) => idsA.has(u._id)) && got.a.every((u) => idsA.has(u._id)));
  check('updates never expose a userId field', [...got.a, ...got.b].every((u) => u.userId === undefined));

  // 6. MongoDB is the source of truth: reloading through the API matches the last live update
  const lastA = got.a.filter((u) => idsA.has(u._id)).pop();
  check(`the last live update matches the API (${lastA?.status} vs ${dA[0]?.status})`, lastA?.status === dA[0]?.status);

  [a, b, liar].forEach((c) => c.socket?.disconnect());
  process.exit(0);
})();