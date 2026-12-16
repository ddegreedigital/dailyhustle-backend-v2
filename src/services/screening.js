/**
 * Screening questions: up to 5 multiple-choice questions an employer sets on
 * a campaign. A worker answers before starting; 2 tries. The correct answers
 * stay on the server.
 */
const mongoose = require("mongoose");
const { taskModel, screeningResultModel } = require("../models");
const { AppError } = require("../middleware/error");
const policy = require("../utils/policy");

const MAX_Q = 5;
const MAX_TRIES = 2;
const clip = (s, n) => String(s || "").trim().slice(0, n);

/**
 * Check what the employer sent and split it into public questions and the
 * private answer key. Returns null when there are no questions.
 */
const prepare = (input) => {
  if (!input || !Array.isArray(input.questions) || !input.questions.length) return null;
  if (input.questions.length > MAX_Q) throw new AppError(400, `Use at most ${MAX_Q} screening questions.`);
  const questions = [];
  const key = [];
  input.questions.forEach((x, i) => {
    const q = clip(x && x.q, 200);
    const options = (Array.isArray(x && x.options) ? x.options : []).map((o) => clip(o, 120)).filter(Boolean);
    const answer = Number(x && x.answer);
    if (!q) throw new AppError(400, `Question ${i + 1} is empty.`);
    if (options.length < 2 || options.length > 4) throw new AppError(400, `Question ${i + 1} needs 2 to 4 answers.`);
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) throw new AppError(400, `Mark the right answer for question ${i + 1}.`);
    questions.push({ q, options });
    key.push(answer);
  });
  const verdict = policy.check(questions.map((x) => `${x.q} ${x.options.join(" ")}`).join("\n") + "\n(screening questions for the task)");
  const blocks = verdict.issues.filter((i) => i.level === "block");
  if (blocks.length) throw new AppError(400, blocks.map((b) => b.message).join(" "));
  const pass = Number(input.pass_pct);
  return { screening: { questions, pass_pct: pass >= 50 && pass <= 100 ? Math.round(pass) : 100 }, screening_key: key };
};

const has = (task) => Boolean(task && task.screening && task.screening.questions && task.screening.questions.length);

const status = async ({ task_id, user_id }) => {
  if (!mongoose.isValidObjectId(task_id)) throw new AppError(404, "Task not found.");
  const task = await taskModel.findById(task_id).select("screening");
  if (!task) throw new AppError(404, "Task not found.");
  if (!has(task)) return { required: false };
  const r = await screeningResultModel.findOne({ task_id, user_id }).lean();
  return {
    required: true,
    passed: Boolean(r && r.passed),
    attempts_left: Math.max(0, MAX_TRIES - ((r && r.attempts) || 0)),
    pass_pct: task.screening.pass_pct,
    questions: r && r.passed ? [] : task.screening.questions,
  };
};

const submit = async ({ task_id, user_id, answers }) => {
  if (!mongoose.isValidObjectId(task_id)) throw new AppError(404, "Task not found.");
  const task = await taskModel.findById(task_id).select("screening +screening_key");
  if (!task) throw new AppError(404, "Task not found.");
  if (!has(task)) return { required: false, passed: true };
  const key = task.screening_key || [];
  if (!Array.isArray(answers) || answers.length !== key.length) throw new AppError(400, "Answer every question.");
  // Claim an attempt first, so two quick submits can't get extra tries.
  const claimed = await screeningResultModel.findOneAndUpdate(
    { task_id, user_id, passed: { $ne: true }, attempts: { $lt: MAX_TRIES } },
    { $inc: { attempts: 1 } },
    { upsert: true, new: true },
  ).catch((err) => {
    if (err && err.code === 11000) return null; // already passed or out of tries
    throw err;
  });
  if (!claimed) {
    const r = await screeningResultModel.findOne({ task_id, user_id }).lean();
    if (r && r.passed) return { passed: true, score: r.score, attempts_left: Math.max(0, MAX_TRIES - r.attempts) };
    throw new AppError(400, "You've used both tries for this task.");
  }
  const right = key.reduce((n, a, i) => n + (Number(answers[i]) === a ? 1 : 0), 0);
  const score = Math.round((right / key.length) * 100);
  const passed = score >= (task.screening.pass_pct || 100);
  await screeningResultModel.updateOne({ _id: claimed._id }, { $set: { score, passed } });
  return { passed, score, attempts_left: Math.max(0, MAX_TRIES - claimed.attempts) };
};

/** Throws unless the worker passed this task's screening (if it has one). */
const assertPassed = async (task, user_id) => {
  if (!has(task)) return;
  const r = await screeningResultModel.findOne({ task_id: task._id, user_id }).select("passed").lean();
  if (!(r && r.passed)) throw new AppError(403, "Answer the screening questions first.");
};

module.exports = { prepare, status, submit, assertPassed, MAX_Q, MAX_TRIES };
