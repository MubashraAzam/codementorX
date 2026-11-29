

function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=()");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (req.secure || req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
  next();
}

function hasBadKey(value, depth = 0) {
  if (depth > 20 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((v) => hasBadKey(v, depth + 1));
  return Object.keys(value).some((k) => k.startsWith("$") || k.includes(".") || k === "__proto__" || k === "constructor" || hasBadKey(value[k], depth + 1));
}

function blockOperatorKeys(req, res, next) {
  if (hasBadKey(req.body) || hasBadKey(req.query) || hasBadKey(req.params)) {
    return res.status(400).json({ message: "Invalid request" });
  }
  next();
}

function hideServerErrors(req, res, next) {
  if (process.env.NODE_ENV !== "production") return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 500 && body && typeof body === "object" && "error" in body) {
      const rest = { ...body };
      delete rest.error;
      console.error(`[api] ${req.method} ${req.originalUrl} -> ${res.statusCode}: ${body.error}`);
      return json(rest);
    }
    return json(body);
  };
  next();
}

// rateLimit({ windowMs, max, key(req), message }) -> middleware
function rateLimit({ windowMs, max, key = (req) => req.ip, message = "Too many requests. Please try again later." }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, list] of hits) {
      const recent = list.filter((t) => now - t < windowMs);
      if (recent.length) hits.set(k, recent); else hits.delete(k);
    }
  }, Math.min(windowMs, 10 * 60 * 1000)).unref();

  return (req, res, next) => {
    const k = String(key(req) || req.ip || "unknown").slice(0, 200);
    const now = Date.now();
    const recent = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      const waitMin = Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 60000));
      res.setHeader("Retry-After", String(waitMin * 60));
      return res.status(429).json({ message: `${message} Please wait ${waitMin} minute${waitMin === 1 ? "" : "s"}.`, code: "RATE_LIMIT" });
    }
    recent.push(now);
    hits.set(k, recent);
    next();
  };
}

const MIN = 60 * 1000;
const loginIdentity = (req) => `${req.ip}|${String(req.body?.username || "").trim().toLowerCase()}`;
const limits = {
  // 10 tries per account per 15 min from one address, 40 per address overall
  loginPerAccount: rateLimit({ windowMs: 15 * MIN, max: 10, key: loginIdentity, message: "Too many login attempts." }),
  loginPerIp: rateLimit({ windowMs: 15 * MIN, max: 40, message: "Too many login attempts." }),
  register: rateLimit({ windowMs: 60 * MIN, max: 10, message: "Too many sign-ups from this network." }),
  verifyEmail: rateLimit({ windowMs: 15 * MIN, max: 30 }),
  publicLookup: rateLimit({ windowMs: 1 * MIN, max: 60 }),
};

module.exports = { securityHeaders, blockOperatorKeys, hideServerErrors, rateLimit, limits };
