function createLimiter({ limit, windowMs }) {
  const requests = new Map();

  function check(key, limitOverride) {
    const max = limitOverride ?? limit;
    const now = Date.now();
    const entry = requests.get(key);

    if (!entry || now >= entry.resetTime) {
      requests.set(key, { count: 1, resetTime: now + windowMs });
      return { allowed: true };
    }

    entry.count += 1;

    if (entry.count > max) {
      const retryAfterMs = entry.resetTime - now;
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      return { allowed: false, retryAfterSeconds, retryAfterMs };
    }

    return { allowed: true };
  }

  function middleware(getKey) {
    return function (req, res, next) {
      const key = getKey(req);
      const result = check(key);

      if (!result.allowed) {
        res.set('Retry-After', String(result.retryAfterSeconds));
        return res.status(429).json({
          error: 'Too many requests. Please try again later.',
        });
      }

      next();
    };
  }

  return { check, middleware };
}

module.exports = { createLimiter };