const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjZhYmYyOWUzMWEyMzEyY2ZhNzg3MGE1NSIsImlhdCI6MTc5MzE3Mjg1MSwiZXhwIjoxNzkzMTczNzUxfQ.nol9mMjii94p8G8tPb2b1HTuCsiGuG0KxHrV3nc3tv0';

async function sendEvent(i) {
  const res = await fetch('http://localhost:5001/api/events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      'Idempotency-Key': `rate-test-${Date.now()}-${i}`, // unique every time
    },
    body: JSON.stringify({ type: 'test.event', data: { i } }),
  });

  const retryAfter = res.headers.get('retry-after');
  console.log(
    `Request ${i}: status ${res.status}` +
      (retryAfter ? `, Retry-After: ${retryAfter}` : '')
  );
}

async function run() {
  for (let i = 1; i <= 21; i++) {
    await sendEvent(i);
  }
}

run();