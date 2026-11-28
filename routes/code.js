const express = require("express");
const axios = require("axios");
const { protect } = require("../middleware/authMiddleware");

// Module 4.1 — runs C++ and Java code on a remote sandbox (Python,
// JavaScript and React run inside the student's browser, so they cost nothing).
//
// Two free runners are supported. Piston is tried first; Judge0 is the backup:
//   1. Judge0  — backup, used when JUDGE0_URL is set.
//        RapidAPI free plan: JUDGE0_URL=https://judge0-ce.p.rapidapi.com
//                            JUDGE0_KEY=<RapidAPI key>  JUDGE0_HOST=judge0-ce.p.rapidapi.com
//        Self-hosted:        JUDGE0_URL=http://your-server:2358   (no key)
//   2. Piston  — always tried first. Needs no key: the public instance at
//        https://emkc.org/api/v2/piston (rate limited), or your own Piston
//        server with PISTON_URL=http://your-server:2000/api/v2
// CODE_RUNNER=judge0 | piston forces only one of them.
const router = express.Router();

const LANGUAGE_IDS = { cpp: 54, java: 62 }; // Judge0 CE: C++ (GCC 9.2.0), Java (OpenJDK 13)
const MAX_CODE = 50000;
const MAX_STDIN = 10000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_RUNS = Number(process.env.RUNS_PER_10_MIN) || 20; // the free Judge0 plan is ~50 runs/day
const runs = new Map();

const b64 = (s) => Buffer.from(s || "", "utf8").toString("base64");
const unb64 = (s) => (s ? Buffer.from(s, "base64").toString("utf8") : "");

function limit(req, res, next) {
  const key = String(req.user._id);
  const now = Date.now();
  const recent = (runs.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_RUNS) {
    return res.status(429).json({ message: "Run limit reached for now. Please wait a few minutes before running C++/Java code again.", code: "RUN_LIMIT" });
  }
  recent.push(now);
  runs.set(key, recent);
  return next();
}

const PISTON_LANG = { cpp: { language: "c++", file: "main.cpp" }, java: { language: "java", file: "Main.java" } };

// Which runners to try, in order. Piston goes first (no key, no daily quota);
// Judge0 is the backup when JUDGE0_URL is set, so its small free quota
// (about 50 runs a day) is kept for the moments Piston is down or busy.
// CODE_RUNNER=judge0 | piston forces a single runner.
function runnerPlan() {
  const forced = (process.env.CODE_RUNNER || "").toLowerCase();
  if (forced === "judge0" || forced === "piston") return [forced];
  return process.env.JUDGE0_URL ? ["piston", "judge0"] : ["piston"];
}

async function runJudge0(language, code, stdin) {
  const headers = { "Content-Type": "application/json" };
  if (process.env.JUDGE0_KEY) {
    headers["X-RapidAPI-Key"] = process.env.JUDGE0_KEY;
    headers["X-RapidAPI-Host"] = process.env.JUDGE0_HOST || new URL(process.env.JUDGE0_URL).host;
  }
  const url = `${process.env.JUDGE0_URL.replace(/\/$/, "")}/submissions?base64_encoded=true&wait=true`;
  const { data } = await axios.post(url, {
    source_code: b64(code),
    language_id: LANGUAGE_IDS[language],
    stdin: b64(stdin),
    cpu_time_limit: 5,
    wall_time_limit: 10,
    memory_limit: 128000,
  }, { headers, timeout: 30000 });
  return {
    status: data?.status?.description || "Unknown",
    ok: data?.status?.id === 3, // 3 = Accepted (ran without errors)
    stdout: unb64(data?.stdout),
    stderr: unb64(data?.stderr),
    compileOutput: unb64(data?.compile_output),
    time: data?.time ? Number(data.time) : null,
    memory: data?.memory ?? null,
  };
}

async function runPiston(language, code, stdin) {
  const base = (process.env.PISTON_URL || "https://emkc.org/api/v2/piston").replace(/\/$/, "");
  const { language: lang, file } = PISTON_LANG[language];
  const { data } = await axios.post(`${base}/execute`, {
    language: lang,
    version: "*",
    files: [{ name: file, content: code }],
    stdin,
    compile_timeout: 10000,
    run_timeout: 5000,
  }, { headers: { "Content-Type": "application/json" }, timeout: 30000 });
  const compile = data?.compile;
  const run = data?.run || {};
  const compileFailed = compile && compile.code !== 0 && compile.code != null;
  const ok = !compileFailed && run.code === 0 && !run.signal;
  return {
    status: compileFailed ? "Compilation Error" : run.signal === "SIGKILL" ? "Time Limit Exceeded" : ok ? "Accepted" : "Runtime Error",
    ok,
    stdout: compileFailed ? "" : run.stdout || "",
    stderr: compileFailed ? "" : run.stderr || "",
    compileOutput: compileFailed ? compile.stderr || compile.output || "" : "",
    time: null,
    memory: null,
  };
}

// Which runner the server will use (shown in the Code Lab).
router.get("/status", protect, (req, res) => {
  const plan = runnerPlan();
  res.json({ cppJava: plan[0], backup: plan[1] || null, browser: ["python", "javascript", "react"] });
});

function explainFailure(runner, err) {
  const status = err.response?.status;
  console.error(`[code-run:${runner}]`, status, err.response?.data || err.message);
  if (status === 429) return { http: 429, body: { message: "The code runner is busy or its free limit is used up. Wait a minute and try again.", code: "RUNNER_QUOTA" } };
  if (runner === "piston" && (status === 401 || status === 403)) {
    return { http: 503, body: { message: "The free public C++/Java runner refused the request. Add the free Judge0 key as a backup (see HOW_TO_APPLY.txt).", code: "RUNNER_NOT_CONFIGURED" } };
  }
  return { http: 502, body: { message: "The code runner is not responding. Please try again." } };
}

router.post("/run", protect, limit, async (req, res) => {
  const { language } = req.body;
  const code = typeof req.body.code === "string" ? req.body.code : "";
  const stdin = typeof req.body.stdin === "string" ? req.body.stdin.slice(0, MAX_STDIN) : "";
  if (!LANGUAGE_IDS[language]) {
    return res.status(400).json({ message: "Only C++ and Java run on the server. Python, JavaScript and React run in your browser." });
  }
  if (!code.trim()) return res.status(400).json({ message: "Write some code first" });
  if (code.length > MAX_CODE) return res.status(413).json({ message: "Code is too long" });

  const plan = runnerPlan();
  if (plan.length === 1 && plan[0] === "judge0" && !process.env.JUDGE0_URL) {
    return res.status(503).json({ message: "The C++/Java runner is not set up yet (JUDGE0_URL is missing on the server).", code: "RUNNER_NOT_CONFIGURED" });
  }

  // Try each runner in turn. A program error (compile error, wrong output) is a
  // normal result and is returned at once; only a runner failure moves on to the backup.
  let failure = null;
  for (const runner of plan) {
    if (runner === "judge0" && !process.env.JUDGE0_URL) continue;
    try {
      const result = runner === "judge0" ? await runJudge0(language, code, stdin) : await runPiston(language, code, stdin);
      return res.json({ ...result, runner, usedBackup: runner !== plan[0] });
    } catch (err) {
      failure = explainFailure(runner, err);
    }
  }
  return res.status(failure.http).json(failure.body);
});

module.exports = router;
