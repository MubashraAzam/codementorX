const express = require("express");
const mongoose = require("mongoose");
const Roadmap = require("../models/Roadmap");
const { protect } = require("../middleware/authMiddleware");
const { askAI } = require("../utils/aiProviders");
const { parseAIJson } = require("../utils/aiJson");
const { LANGUAGES, LANG_LABEL, LEVELS, isLanguage } = require("../data/curriculum");
const Progress = require("../models/Progress");
const { isEnrolled } = require("../utils/userAccount");
const { aiRateLimit } = require("../middleware/aiRateLimit");

// Module 2.4 — AI Roadmap Generator for languages without a built-in course.
const router = express.Router();

const MAX_SAVED = 30;
const COOLDOWN_MS = 15 * 1000;
const EXPERIENCE = ["beginner", "intermediate", "advanced"];

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
// An item can be a plain string or an object such as {"task": "..."} / {"title": "...", "desc": "..."}
const itemText = (v, max) => {
  if (typeof v === "string") return text(v, max);
  if (v && typeof v === "object") {
    const main = v.title || v.name || v.task || v.text || v.description || v.desc || v.concept || v.exercise || "";
    const extra = v.title && (v.desc || v.description) ? `: ${v.desc || v.description}` : "";
    return text(`${main}${extra}`, max);
  }
  return "";
};
const list = (v, maxItems, maxLen) =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n|;|•/) : []).map((x) => itemText(x, maxLen)).filter(Boolean).slice(0, maxItems);
// AIs do not always use our key names, so accept the common alternatives too
const pick = (obj, keys) => { for (const k of keys) if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k]; return undefined; };

// If someone asks for a language we already teach, point them to the full course.
function builtInTrackFor(topic) {
  const t = topic.toLowerCase().replace(/\s+/g, "");
  const aliases = { "c++": "cpp", cpp: "cpp", js: "javascript", "reactjs": "react", "react.js": "react" };
  if (aliases[t]) return aliases[t];
  return LANGUAGES.find((l) => LANG_LABEL[l].toLowerCase().replace(/\s+/g, "") === t) || null;
}

function cleanStage(s) {
  const project = pick(s, ["project", "miniProject", "mini_project", "projectIdea"]);
  const stage = {
    title: text(pick(s, ["title", "name", "stage", "phase", "topic", "heading"]), 100),
    duration: text(pick(s, ["duration", "time", "timeline", "weeks", "timeframe"]), 40),
    concepts: list(pick(s, ["concepts", "topics", "skills", "learn", "keyConcepts", "key_concepts", "whatToLearn"]), 10, 120),
    exercises: list(pick(s, ["exercises", "practice", "tasks", "practiceExercises", "practice_exercises", "exercise"]), 6, 240),
    debugging: list(pick(s, ["debugging", "debug", "debuggingTasks", "debugging_tasks", "bugs", "debugPractice"]), 4, 240),
    project: typeof project === "string"
      ? { title: text(project, 100), desc: "" }
      : { title: text(pick(project, ["title", "name"]), 100), desc: text(pick(project, ["desc", "description", "details"]), 400) },
    done: false,
  };
  // a stage with a title but no concept list still helps: use the practice tasks as its topics
  if (!stage.concepts.length && stage.title) stage.concepts = [stage.title];
  return stage;
}

function cleanRoadmap(raw, topic) {
  const root = Array.isArray(raw) ? { stages: raw } : (raw?.roadmap && typeof raw.roadmap === "object" && !Array.isArray(raw.roadmap) ? raw.roadmap : raw);
  const rawStages = pick(root, ["stages", "phases", "modules", "steps", "weeks", "roadmap", "milestones"]);
  const stages = (Array.isArray(rawStages) ? rawStages : [])
    .map(cleanStage)
    .filter((s) => s.title && s.concepts.length);
  if (stages.length < 2) throw new Error(`The AI returned too few usable stages (${stages.length})`);
  const capstone = pick(root, ["capstone", "finalProject", "final_project", "capstoneProject"]);
  return {
    title: text(pick(root, ["title", "name"]), 120) || `${topic} Learning Roadmap`,
    overview: text(pick(root, ["overview", "summary", "description", "intro"]), 800),
    stages: stages.slice(0, 12),
    capstone: typeof capstone === "string"
      ? { title: text(capstone, 100), desc: "" }
      : { title: text(pick(capstone, ["title", "name"]), 100), desc: text(pick(capstone, ["desc", "description", "details"]), 600) },
  };
}

// When the answer was cut off (too long), keep every stage that arrived complete.
function salvage(raw) {
  const t = String(raw || "");
  const at = t.search(/"(stages|phases|modules|steps|weeks|milestones)"\s*:\s*\[/);
  if (at === -1) return null;
  const head = t.slice(0, at);
  const out = { stages: [] };
  const titleM = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
  const ovM = /"overview"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
  try { if (titleM) out.title = JSON.parse(`"${titleM[1]}"`); if (ovM) out.overview = JSON.parse(`"${ovM[1]}"`); } catch { /* ignore */ }
  let i = t.indexOf("[", at) + 1, depth = 0, start = -1, inStr = false, esc = false;
  for (; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}") { depth--; if (depth === 0 && start >= 0) { try { out.stages.push(JSON.parse(t.slice(start, i + 1))); } catch { /* skip */ } start = -1; } }
    else if (c === "]" && depth === 0) break;
  }
  return out.stages.length ? out : null;
}

function summary(r) {
  return {
    _id: r._id,
    topic: r.topic,
    title: r.title,
    experience: r.experience,
    stageCount: r.stages.length,
    doneCount: r.stages.filter((s) => s.done).length,
    createdAt: r.createdAt,
  };
}

// Module 2.4: weak topics from the student's latest level reports (MCQ results)
async function weakTopicsFor(userId, language) {
  if (!isLanguage(language)) return [];
  const progress = await Progress.findOne({ userId, language });
  const reports = progress?.levelReports ? [...progress.levelReports.entries()] : [];
  const seen = new Map();
  reports
    .map(([i, r]) => ({ i: Number(i), r }))
    .filter((x) => x.r && Array.isArray(x.r.weakTopics))
    .sort((a, b) => new Date(b.r.at || 0) - new Date(a.r.at || 0))
    .forEach(({ i, r }) => r.weakTopics.forEach((topic) => {
      const name = text(topic, 80);
      if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), { topic: name, level: i + 1, levelTitle: LEVELS[language]?.[i]?.title || LEVELS[language]?.[i] || "" });
    }));
  return [...seen.values()].slice(0, 8);
}

router.get("/weak-topics", protect, async (req, res) => {
  try {
    const language = isLanguage(req.query.language) ? req.query.language : req.user.language;
    const topics = isEnrolled(req.user, language) ? await weakTopicsFor(req.user._id, language) : [];
    res.json({ language: language || null, label: LANG_LABEL[language] || "", topics });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

router.post("/", protect, aiRateLimit, async (req, res) => {
  try {
    let topic = text(req.body.topic, 60);
    const goal = text(req.body.goal, 200);
    const experience = EXPERIENCE.includes(req.body.experience) ? req.body.experience : "beginner";
    const hoursPerWeek = Math.min(Math.max(parseInt(req.body.hoursPerWeek, 10) || 5, 1), 40);

    // "Revise my weak topics": a short plan built from the student's own MCQ reports
    let weak = [];
    if (req.body.fromWeakTopics) {
      const language = isLanguage(req.body.language) ? req.body.language : req.user.language;
      if (!isEnrolled(req.user, language)) return res.status(400).json({ message: "Enroll in this course first" });
      weak = await weakTopicsFor(req.user._id, language);
      if (!weak.length) return res.status(400).json({ message: "No weak topics yet. Take a level's MCQs first, then try again." });
      topic = `${LANG_LABEL[language]} revision`;
    } else {
      if (topic.length < 1) return res.status(400).json({ message: "Enter the language or technology you want to learn" });
      // a built-in track the student studies: also focus on their weak topics there
      const track = builtInTrackFor(topic);
      if (track && isEnrolled(req.user, track)) weak = await weakTopicsFor(req.user._id, track);
    }

    const count = await Roadmap.countDocuments({ userId: req.user._id });
    if (count >= MAX_SAVED) return res.status(400).json({ message: `You can keep up to ${MAX_SAVED} roadmaps. Delete one to create another.` });
    const last = await Roadmap.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
    if (last && Date.now() - last.createdAt.getTime() < COOLDOWN_MS) {
      return res.status(429).json({ message: "Please wait a few seconds before generating another roadmap" });
    }

    const weakLine = weak.length
      ? `\nThis student is weak in these topics (from their level tests): ${weak.map((w) => `${w.topic} (level ${w.level})`).join("; ")}. Start with these topics and give them extra practice and debugging tasks.`
      : "";
    const prompt = `Create a personalised learning roadmap for someone who wants to learn "${topic}".
Learner level: ${experience}. Time available: about ${hoursPerWeek} hours per week.${goal ? ` Their goal: ${goal}.` : ""}${weakLine}
If "${topic}" is not a real programming language, framework or technology, still return the JSON but base it on the closest real programming topic.

Make ${weak.length ? "4 to 6" : "6 to 8"} stages in the order they should be learned. Keep every item short (under 20 words). For each stage give:
- "title" and "duration" (e.g. "Week 1-2", based on the hours per week)
- "concepts": 3-5 concepts to learn
- "exercises": 2-3 short practice exercises
- "debugging": 1-2 debugging practice tasks (describe a typical bug to find and fix)
- "project": a small project with "title" and "desc" (one sentence)
Also give an "overview" (2 sentences) and a final "capstone" project with "title" and "desc".

Return a JSON object only, in this shape:
{"title":"...","overview":"...","stages":[{"title":"...","duration":"...","concepts":["..."],"exercises":["..."],"debugging":["..."],"project":{"title":"...","desc":"..."}}],"capstone":{"title":"...","desc":"..."}}`;

    let cleaned = null;
    let lastProblem = "";
    for (let attempt = 0; attempt < 2 && !cleaned; attempt++) {
      let answer = "";
      try {
        answer = await askAI(prompt, { maxTokens: 6000, json: true, timeoutMs: 90000 });
        cleaned = cleanRoadmap(parseAIJson(answer), topic);
      } catch (err) {
        lastProblem = err.message;
        // a cut-off answer: keep the complete stages
        const saved = salvage(answer);
        if (saved) { try { cleaned = cleanRoadmap(saved, topic); } catch { /* try again */ } }
        if (!cleaned) console.warn(`[roadmap] attempt ${attempt + 1} failed: ${err.message} | answer starts: ${String(answer).slice(0, 160).replace(/\s+/g, " ")}`);
      }
    }
    if (!cleaned) {
      return res.status(503).json({ message: "The AI could not make the roadmap right now. Please try again in a minute.", reason: lastProblem.slice(0, 200) });
    }

    const roadmap = await Roadmap.create({ userId: req.user._id, topic, goal, experience, hoursPerWeek, ...cleaned });
    res.status(201).json({ roadmap, builtInTrack: weak.length && req.body.fromWeakTopics ? null : builtInTrackFor(topic) });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

router.get("/", protect, async (req, res) => {
  try {
    const roadmaps = await Roadmap.find({ userId: req.user._id }).sort({ createdAt: -1 });
    res.json({ roadmaps: roadmaps.map(summary) });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

async function loadOwn(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: "Invalid roadmap id" });
    return null;
  }
  const roadmap = await Roadmap.findOne({ _id: req.params.id, userId: req.user._id });
  if (!roadmap) res.status(404).json({ message: "Roadmap not found" });
  return roadmap;
}

router.get("/:id", protect, async (req, res) => {
  try {
    const roadmap = await loadOwn(req, res);
    if (roadmap) res.json({ roadmap, builtInTrack: builtInTrackFor(roadmap.topic) });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

// Tick a stage as done / not done.
router.patch("/:id/stages/:index", protect, async (req, res) => {
  try {
    const roadmap = await loadOwn(req, res);
    if (!roadmap) return;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || !roadmap.stages[index]) return res.status(400).json({ message: "Invalid stage" });
    roadmap.stages[index].done = !!req.body.done;
    await roadmap.save();
    res.json({ roadmap });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

router.delete("/:id", protect, async (req, res) => {
  try {
    const roadmap = await loadOwn(req, res);
    if (!roadmap) return;
    await roadmap.deleteOne();
    res.json({ message: "Roadmap deleted" });
  } catch (error) {
    res.status(500).json({ message: "Server error", error: error.message });
  }
});

module.exports = router;
