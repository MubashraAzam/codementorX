// Test-only: replaces utils/aiProviders with a fake, so tests never call Gemini/Groq.
const path = require("path");
const target = path.resolve(__dirname, "../utils/aiProviders");
global.__aiCalls = [];
const Q = (type, i) => ({
  type, topic: ["if", "elif", "else", "comparison operators"][i % 4],
  q: `${type} question ${i + 1}?`, code: type === "concept" ? "" : `x = ${i}\nprint(x)`,
  opts: [`opt A${i}`, `opt B${i}`, `opt C${i}`, `opt D${i}`], ans: 1, exp: "Because B.",
});
async function fake(prompt) {
  global.__aiCalls.push(prompt.slice(0, 80));
  if (global.__aiFail) throw new Error("fake provider down");
  if (prompt.includes("learning roadmap")) return JSON.stringify({ title: "Go roadmap", overview: "o", stages: [1, 2, 3, 4, 5, 6].map((n) => ({ title: `Stage ${n}: basics`, duration: "Week 1-2", concepts: ["Variables and types", "Control flow"], exercises: ["Write a calculator"], debugging: ["Fix an off-by-one loop"], project: { title: "Mini project", desc: "Build a small CLI tool" } })), capstone: { title: "Capstone", desc: "Build a web service" } });
  if (prompt.includes("overview cards")) return JSON.stringify({
    bigIdea: "Programs make **choices** with `if`.",
    flow: { type: "decision", title: "How Python decides", checks: [{ cond: "age >= 18", result: "You can vote!" }, { cond: "age >= 16", result: "Almost there!" }], else: "Too young", samples: [{ label: "age 12", hit: 2 }, { label: "age 17", hit: 1 }, { label: "age 20", hit: 0 }] },
    cards: [{ front: "==", label: "equal", back: "5 == 5 → True" }, { front: "!=", label: "not equal", back: "3 != 4 → True" }, { front: ">", label: "greater", back: "7 > 9 → False" }, { front: "<", label: "less", back: "2 < 8 → True" }],
    mistake: { title: "= vs ==", text: "`=` stores, `==` compares.", wrong: "if age = 18:", right: "if age == 18:" },
    recap: ["`if` runs a block when True", "`elif` checks another condition", "`else` catches the rest", "`==` compares"],
    example: { file: "vote.py", code: 'age = int(input("Your age: "))\nif age >= 18:\n    print("You can vote!")\nelif age >= 16:\n    print("Almost there!")\nelse:\n    print("Too young to vote")', inputs: ["12", "17", "20"] },
  });
  if (prompt.includes("Write a complete lesson")) return "## Introduction\nConditions let programs choose.\n\n## Key Concepts\n### The if statement\nRuns code when True.\n```python\nif 5 > 3:\n    print(\"yes\")\n```\n### elif and else\nMore choices.\n\n## Common Mistakes\n- Using = instead of ==\n- Forgetting the colon\n\n## Summary\n- if, elif, else";
  if (prompt.includes("practice exercises")) return JSON.stringify({ exercises: [
    { title: "Grade checker", description: "Read a score and print A for 80+, B for 60-79, else Fail.", expectedOutput: "A", starterCode: "score = int(input())\n# TODO" },
    { title: "Even or odd", description: "Print even or odd for a number.", expectedOutput: "even", starterCode: "n = int(input())" },
    { title: "Login", description: "Check a username and password.", expectedOutput: "Welcome", starterCode: "" },
  ] });
  if (prompt.includes("level assessment")) return JSON.stringify({ questions: [0, 1, 2, 3].map((i) => Q("concept", i)).concat([4, 5, 6].map((i) => Q("output", i)), [7, 8, 9].map((i) => Q("debug", i))) });
  if (prompt.includes("Score this rubric")) return JSON.stringify({ rubric: { requirements: 8, correctness: 8, quality: 7, structure: 7 }, stars: 2, feedback: "Good work." });
  return "Fake mentor answer about the topic. What do you think happens next?";
}
require.cache[target] = { id: target, filename: target, loaded: true, exports: { askAI: fake, askGroq: fake, askGemini: fake } };
