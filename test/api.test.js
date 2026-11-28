// End-to-end API test for Modules 1–4 (+ the new lesson-overview route and the
// Piston → Judge0 backup). Runs the real Express app against a local
// MongoDB-compatible database (FerretDB) with a fake AI and fake code runners.
//   node test/api.test.js
process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/cmx_test_" + Date.now();
// Safety: the test deletes its database at the end, so never run it against Atlas / a real database.
if (/mongodb\+srv|mongodb\.net/.test(process.env.MONGO_URI)) {
  console.error("Refusing to run tests against a cloud database. Use a local MongoDB, e.g. MONGO_URI=mongodb://127.0.0.1:27017/cmx_test");
  process.exit(1);
}
process.env.JWT_SECRET = "test-secret";
process.env.PORT = "5055";
process.env.PISTON_URL = "http://127.0.0.1:5601";
process.env.JUDGE0_URL = "http://127.0.0.1:5602";
process.env.CLIENT_URL = "http://localhost:4173";
delete process.env.SMTP_HOST;
require("./mockAI");
const runners = require("./fakeRunners");
require("../server");
const mongoose = require("mongoose");

const BASE = "http://127.0.0.1:5055";
let pass = 0;
let fail = 0;
const results = [];
function check(module, name, ok, extra = "") {
  if (ok) pass += 1;
  else fail += 1;
  results.push(`${ok ? "PASS" : "FAIL"}  [${module}] ${name}${!ok && extra ? `  -> ${extra}` : ""}`);
}
async function api(path, { method = "GET", body, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  for (let i = 0; i < 50 && mongoose.connection.readyState !== 1; i += 1) await wait(200);
  await wait(300);

  /* ================= MODULE 1 — User management ================= */
  let r = await api("/api/auth/register", { method: "POST", body: { username: "weak", email: "weak@x.com", password: "abc" } });
  check("M1", "weak password is rejected", r.status === 400);
  r = await api("/api/auth/register", { method: "POST", body: { username: "ayesha", email: "ayesha@x.com", password: "Strong#Pass1" } });
  check("M1", "register returns a token", r.status === 201 && !!r.data?.token, JSON.stringify(r.data));
  let token = r.data?.token;
  check("M1", "new account is not email-verified yet", r.data?.emailVerified === false);
  r = await api("/api/auth/register", { method: "POST", body: { username: "ayesha", email: "other@x.com", password: "Strong#Pass1" } });
  check("M1", "duplicate username is rejected", r.status === 400);
  r = await api("/api/auth/login", { method: "POST", body: { username: "ayesha@x.com", password: "Strong#Pass1" } });
  check("M1", "login with email works", r.status === 200 && !!r.data?.token, JSON.stringify(r.data));
  r = await api("/api/auth/login", { method: "POST", body: { username: "ayesha", password: "wrong" } });
  check("M1", "wrong password is rejected", r.status === 400 || r.status === 401);
  r = await api("/api/auth/login", { method: "POST", body: { username: "ayesha", password: "Strong#Pass1" } });
  token = r.data?.token;
  check("M1", "login with username works", !!token);
  r = await api("/api/auth/resend-verification", { method: "POST", token });
  check("M1", "resend verification email", r.status === 200 || r.status === 429, `${r.status} ${JSON.stringify(r.data)}`);
  r = await api("/api/courses/enroll", { method: "POST", token, body: { language: "python" } });
  check("M1", "enroll in Python", r.status === 200 && r.data?.language === "python" && r.data?.enrollments?.includes("python"), JSON.stringify(r.data));
  r = await api("/api/courses/enroll", { method: "POST", token, body: { language: "cpp" } });
  check("M1", "enroll in C++ too (multi-course)", r.data?.enrollments?.length === 2 && r.data?.language === "cpp");
  r = await api("/api/courses/active", { method: "PUT", token, body: { language: "python" } });
  check("M1", "switch active course back to Python", r.status === 200 && r.data?.language === "python");
  r = await api("/api/courses/active", { method: "PUT", token, body: { language: "java" } });
  check("M1", "cannot switch to a course you did not join", r.status === 403);
  r = await api("/api/courses", { token });
  check("M1", "course list shows 5 tracks with enrollment", r.data?.courses?.length === 5 && r.data.courses.filter((c) => c.enrolled).length === 2);
  r = await api("/api/auth/me", { token });
  check("M1", "/me returns enrollments", Array.isArray(r.data?.enrollments) && r.data.enrollments.length === 2);
  // logout revokes the token
  const login2 = await api("/api/auth/login", { method: "POST", body: { username: "ayesha", password: "Strong#Pass1" } });
  const oldToken = login2.data.token;
  r = await api("/api/auth/logout", { method: "POST", token: oldToken });
  check("M1", "logout", r.status === 200);
  r = await api("/api/auth/me", { token: oldToken });
  check("M1", "old token stops working after logout", r.status === 401);
  r = await api("/api/auth/login", { method: "POST", body: { username: "ayesha", password: "Strong#Pass1" } });
  token = r.data.token;

  /* ================= MODULE 2 — Course & learning path ================= */
  r = await api("/api/curriculum");
  check("M2", "5 tracks in the catalogue", r.data?.tracks?.length === 5);
  for (const lang of ["python", "cpp", "java", "javascript", "react"]) {
    r = await api(`/api/curriculum/${lang}`);
    check("M2", `${lang}: 20 levels and projects`, r.data?.levels?.length === 20 && r.data?.projects?.length >= 5);
  }
  r = await api("/api/assessment/python/1/start", { method: "POST", token });
  check("M2", "level 2 is locked before level 1 is passed", r.status === 403 && r.data?.code === "LEVEL_LOCKED");
  r = await api("/api/assessment/java/0/start", { method: "POST", token });
  check("M2", "cannot take a quiz in a course you did not join", r.status === 403);
  r = await api("/api/assessment/python/0/start", { method: "POST", token });
  check("M2", "quiz starts with 10 questions", r.status === 201 && r.data?.questions?.length === 10, JSON.stringify(r.data).slice(0, 200));
  const attemptId = r.data?.attemptId;
  const qs = r.data?.questions || [];
  check("M2", "answers are NOT sent to the browser", qs.every((q) => q.ans === undefined && q.exp === undefined));
  const types = qs.reduce((m, q) => ({ ...m, [q.type]: (m[q.type] || 0) + 1 }), {});
  check("M2", "question mix 4 concept / 3 output / 3 debug", types.concept === 4 && types.output === 3 && types.debug === 3, JSON.stringify(types));
  r = await api(`/api/assessment/attempt/${attemptId}/finish`, { method: "POST", token });
  check("M2", "cannot finish before answering everything", r.status === 400);
  // answer: we do not know the shuffled answer, so lock in option 0 then read the reveal
  let correct = 0;
  for (let i = 0; i < qs.length; i += 1) {
    const first = await api(`/api/assessment/attempt/${attemptId}/answer`, { method: "POST", token, body: { index: i, choice: i < 9 ? 0 : 0 } });
    if (first.data?.correct) correct += 1;
    if (i === 0) {
      const again = await api(`/api/assessment/attempt/${attemptId}/answer`, { method: "POST", token, body: { index: 0, choice: 3 } });
      check("M2", "an answer cannot be changed after it is locked", again.data?.choice === first.data?.choice);
      check("M2", "answer reveals correctIndex + explanation", Number.isInteger(first.data?.correctIndex) && typeof first.data?.exp === "string");
    }
  }
  r = await api(`/api/assessment/attempt/${attemptId}/finish`, { method: "POST", token });
  check("M2", "server grades the quiz", r.status === 200 && r.data?.correct === correct && r.data?.total === 10, JSON.stringify(r.data).slice(0, 200));
  check("M2", "report by type and topic", !!r.data?.report?.byType && !!r.data?.report?.byTopic);
  // pass level 1 properly: new attempt, pick the right answers using the reveal trick on a fresh attempt is not possible,
  // so set the result straight: start a new attempt and choose correctIndex learned per question is not allowed either.
  // Instead give stars by answering with the revealed index on a second attempt (answers are shuffled per attempt).
  // Second attempt: answer correctly (the test reads the answers straight from the database).
  const QuizAttempt = require("../models/QuizAttempt");
  const s2 = await api("/api/assessment/python/0/start", { method: "POST", token });
  const doc = await QuizAttempt.findById(s2.data.attemptId);
  for (let i = 0; i < 10; i += 1) await api(`/api/assessment/attempt/${s2.data.attemptId}/answer`, { method: "POST", token, body: { index: i, choice: i === 9 ? (doc.questions[i].ans + 1) % 4 : doc.questions[i].ans } });
  r = await api(`/api/assessment/attempt/${s2.data.attemptId}/finish`, { method: "POST", token });
  const passed = r.data?.stars === 3 && r.data?.score === 90;
  check("M2", "passing the quiz records stars and unlocks level 2", passed && r.data?.progress?.doneLevels?.includes(0), JSON.stringify(r.data?.progress));
  r = await api("/api/assessment/python/1/start", { method: "POST", token });
  check("M2", "level 2 opens after level 1 is passed", r.status === 201);
  r = await api("/api/progress/python", { token });
  check("M2", "progress keeps the level report (weak topics)", !!r.data?.levelReports?.["0"]);
  r = await api("/api/progress/python/level", { method: "PUT", token, body: { levelIndex: 5, stars: 3 } });
  check("M2", "browser cannot write its own stars (old route removed)", r.status === 404);
  r = await api("/api/roadmaps", { method: "POST", token, body: { topic: "Go", experience: "beginner", hoursPerWeek: 5 } });
  check("M2", "AI roadmap generator creates a roadmap", r.status === 201 || r.status === 200, `${r.status} ${JSON.stringify(r.data).slice(0, 120)}`);

  /* ================= MODULE 3 — AI content & mentorship ================= */
  const L = { language: "python", levelIndex: 0, uiLang: "English" };
  r = await api("/api/ai/ask", { method: "POST", token, body: { prompt: "hi" } });
  check("M3", "open AI proxy /api/ai/ask stays removed", r.status === 404);
  r = await api("/api/mentor/lesson", { method: "POST", token, body: L });
  check("M3", "lesson is generated", r.status === 200 && r.data?.text?.includes("## Key Concepts"));
  r = await api("/api/mentor/lesson", { method: "POST", token, body: L });
  check("M3", "lesson is cached on the second visit", r.data?.cached === true);
  r = await api("/api/mentor/overview", { method: "POST", token, body: L });
  check("M3", "NEW lesson cards (overview) are generated", r.status === 200 && r.data?.flow?.type === "decision" && r.data?.cards?.length === 4 && !!r.data?.example?.code, JSON.stringify(r.data).slice(0, 200));
  r = await api("/api/mentor/overview", { method: "POST", token, body: L });
  check("M3", "NEW lesson cards are cached", r.data?.cached === true);
  r = await api("/api/mentor/overview", { method: "POST", token, body: { ...L, uiLang: "Urdu" } });
  check("M3", "NEW lesson cards in Urdu are a separate cache", r.status === 200 && r.data?.cached === false);
  r = await api("/api/mentor/overview", { method: "POST", token, body: { ...L, levelIndex: 5 } });
  check("M3", "locked level: no lesson cards", r.status === 403);
  r = await api("/api/mentor/practice", { method: "POST", token, body: L });
  const practiceId = r.data?.practiceId;
  check("M3", "practice set with 3 exercises", r.status === 200 && r.data?.exercises?.length === 3);
  r = await api("/api/mentor/hint", { method: "POST", token, body: { ...L, step: 1, target: { type: "lesson" } } });
  check("M3", "lesson hint (step 1)", r.status === 200 && r.data?.step === 1);
  r = await api("/api/mentor/hint", { method: "POST", token, body: { ...L, step: 3, target: { type: "practice", practiceId, index: 0, code: "x=1" } } });
  check("M3", "practice hint (step 3)", r.status === 200 && r.data?.step === 3);
  const qa = await api("/api/assessment/python/1/start", { method: "POST", token });
  r = await api("/api/mentor/hint", { method: "POST", token, body: { language: "python", levelIndex: 1, step: 2, target: { type: "quiz", attemptId: qa.data.attemptId, index: 0 } } });
  check("M3", "quiz hint (step 2)", r.status === 200);
  const lastHint = global.__aiCalls[global.__aiCalls.length - 1];
  check("M3", "quiz hint prompt never contains the answer", !String(lastHint).includes("Because B."));
  r = await api("/api/mentor/solution", { method: "POST", token, body: { ...L, practiceId, index: 1 } });
  check("M3", "worked solution", r.status === 200 && !!r.data?.text);
  r = await api("/api/mentor/ask", { method: "POST", token, body: { ...L, question: "Why elif?", history: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }] } });
  check("M3", "tutor chat with history", r.status === 200 && !!r.data?.text);
  r = await api("/api/mentor/pair", { method: "POST", token, body: { ...L, action: "bugs", code: "print(1" } });
  check("M3", "pair programming: find bugs", r.status === 200 && r.data?.action === "bugs");
  r = await api("/api/mentor/pair", { method: "POST", token, body: { ...L, action: "explain", code: "" } });
  check("M3", "pair programming needs code", r.status === 400);
  r = await api("/api/mentor/example", { method: "POST", token, body: L });
  check("M3", "extra example", r.status === 200);
  r = await api("/api/mentor/lesson", { method: "POST", token, body: { ...L, fresh: true } });
  const r2 = await api("/api/mentor/lesson", { method: "POST", token, body: { ...L, fresh: true } });
  check("M3", "regenerate has a cooldown", r.status === 200 && r2.status === 429);
  global.__aiFail = true;
  r = await api("/api/mentor/ask", { method: "POST", token, body: { ...L, question: "x" } });
  check("M3", "AI failure gives a friendly 503", r.status === 503);
  global.__aiFail = false;

  /* ================= MODULE 4 — Coding environment & assessment ================= */
  r = await api("/api/code/status", { token });
  check("M4", "runner status: Piston first, Judge0 backup", r.data?.cppJava === "piston" && r.data?.backup === "judge0", JSON.stringify(r.data));
  r = await api("/api/code/run", { method: "POST", token, body: { language: "cpp", code: "int main(){}", stdin: "5" } });
  check("M4", "C++ runs on Piston", r.status === 200 && r.data?.runner === "piston" && r.data?.stdout === "piston:5\n" && r.data?.usedBackup === false, JSON.stringify(r.data));
  r = await api("/api/code/run", { method: "POST", token, body: { language: "java", code: "COMPILE_ERROR", stdin: "" } });
  check("M4", "compile errors come back (no backup used)", r.data?.status === "Compilation Error" && r.data?.runner === "piston" && !!r.data?.compileOutput);
  runners.piston = "down";
  const jBefore = runners.judge0Hits;
  r = await api("/api/code/run", { method: "POST", token, body: { language: "cpp", code: "int main(){}", stdin: "7" } });
  check("M4", "Piston down -> Judge0 backup runs it", r.status === 200 && r.data?.runner === "judge0" && r.data?.usedBackup === true && r.data?.stdout === "judge0:7\n" && runners.judge0Hits === jBefore + 1, JSON.stringify(r.data));
  runners.judge0 = "down";
  r = await api("/api/code/run", { method: "POST", token, body: { language: "cpp", code: "int main(){}" } });
  check("M4", "both runners down -> clear error", r.status === 502);
  runners.piston = "ok";
  runners.judge0 = "ok";
  process.env.CODE_RUNNER = "judge0";
  r = await api("/api/code/run", { method: "POST", token, body: { language: "cpp", code: "int main(){}", stdin: "1" } });
  check("M4", "CODE_RUNNER=judge0 forces Judge0", r.data?.runner === "judge0");
  delete process.env.CODE_RUNNER;
  r = await api("/api/code/run", { method: "POST", token, body: { language: "python", code: "print(1)" } });
  check("M4", "Python is not sent to the server (runs in the browser)", r.status === 400);
  // project review + plagiarism
  const code = "marks = []\nfor i in range(5):\n    marks.append(int(input()))\navg = sum(marks) / 5\nif avg >= 50:\n    print('Pass', avg)\nelse:\n    print('Fail', avg)\nprint('GPA', round(avg / 25, 2))\n";
  r = await api("/api/ai/review-project", { method: "POST", token, body: { language: "python", projectId: 0, code, fileName: "grade.py" } });
  check("M4", "AI rubric review saves stars on the server", r.status === 200 && r.data?.stars === 2 && !!r.data?.rubric, JSON.stringify(r.data).slice(0, 200));
  r = await api("/api/ai/review-project", { method: "POST", token, body: { language: "python", projectId: 0, code, fileName: "grade.txt" } });
  check("M4", "wrong file type is rejected", r.status === 400);
  const other = await api("/api/auth/register", { method: "POST", body: { username: "bilal", email: "bilal@x.com", password: "Strong#Pass1" } });
  await api("/api/courses/enroll", { method: "POST", token: other.data.token, body: { language: "python" } });
  r = await api("/api/ai/review-project", { method: "POST", token: other.data.token, body: { language: "python", projectId: 0, code, fileName: "copy.py" } });
  check("M4", "copied project is flagged by the plagiarism check", r.status === 200 && (r.data?.flagged === true || r.data?.similarity?.flagged === true), JSON.stringify(r.data).slice(0, 240));
  r = await api("/api/progress/python", { token });
  check("M4", "original author keeps their project", r.data?.solvedProjects?.["0"]?.stars === 2 && !r.data?.solvedProjects?.["0"]?.flagged);

  console.log(results.join("\n"));
  console.log(`\n${pass} passed, ${fail} failed`);
  await mongoose.connection.dropDatabase().catch(() => {});
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
