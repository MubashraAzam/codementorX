const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);

const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const connectDB = require("./config/db");
const { securityHeaders, blockOperatorKeys, hideServerErrors, limits } = require("./middleware/security");

dotenv.config();
connectDB();

const app = express();
app.disable("x-powered-by");
// Render puts one proxy in front of the app; this makes req.ip the student's real address (used by rate limits).
app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));
app.use(securityHeaders);
const allowedOrigins = (process.env.CLIENT_URL || "")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean)
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true)

      if (allowedOrigins.includes(origin)) {
        return callback(null, true)
      }

      // allow any Vercel preview deployment for this project
      if (/^https:\/\/codementor-x-frontend.*\.vercel\.app$/.test(origin)) {
        return callback(null, true)
      }

      callback(new Error(`CORS blocked for origin: ${origin}`))
    },
    credentials: true,
  })
)
app.use(express.json({ limit: "2mb" }));
// Express 5 leaves req.body undefined when no JSON body is sent; default it so
// routes can destructure safely.
app.use((req, res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});
app.use(blockOperatorKeys);
app.use(hideServerErrors);

// Brute-force and spam protection on the public auth routes
app.post("/api/auth/login", limits.loginPerIp, limits.loginPerAccount);
app.post("/api/auth/register", limits.register);
app.post("/api/auth/verify-email", limits.verifyEmail);
app.post("/api/auth/forgot-password", limits.verifyEmail);
app.post("/api/auth/reset-password", limits.verifyEmail);
app.get("/api/certificate/verify/:certificateNumber", limits.publicLookup);

app.use("/api/auth",        require("./routes/auth"));
app.use("/api/progress",    require("./routes/progress"));
app.use("/api/ai",          require("./routes/ai"));
app.use("/api/certificate", require("./routes/certificate"));
app.use("/api/interview",   require("./routes/interview"));
app.use("/api/assessment",  require("./routes/assessment"));
app.use("/api/courses",     require("./routes/courses"));
app.use("/api/curriculum",  require("./routes/curriculum"));
app.use("/api/roadmaps",    require("./routes/roadmaps"));
app.use("/api/mentor",      require("./routes/mentor"));
app.use("/api/code",        require("./routes/code"));

app.get("/", (req, res) => res.json({ message: "CodeMentor X API running ✅" }));

// Unknown routes and broken JSON bodies get a short JSON answer (no stack traces)
app.use((req, res) => res.status(404).json({ message: "Not found" }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === "entity.parse.failed") return res.status(400).json({ message: "Invalid JSON body" });
  if (err?.type === "entity.too.large") return res.status(413).json({ message: "Request is too large" });
  if (String(err?.message || "").startsWith("CORS blocked")) return res.status(403).json({ message: "Origin not allowed" });
  console.error("[api] unhandled error:", err?.message);
  return res.status(500).json({ message: "Server error" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));