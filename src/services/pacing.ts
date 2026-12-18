/**
 * Campaign scheduling and pacing: a start and end time, and a daily cap on
 * how many workers can start (days run on Lagos time). The cap is taken
 * atomically, so two workers starting at the same moment can't go over it.
 */
const { AppError } = require("../middleware/error");

const lagosDay = (d = new Date()) => new Date(d.getTime() + 3600000).toISOString().slice(0, 10);

const clean = (input, slotsMax) => {
  if (!input || typeof input !== "object") return null;
  const starts = input.starts_at ? new Date(input.starts_at) : null;
  const ends = input.ends_at ? new Date(input.ends_at) : null;
  const cap = input.daily_cap === null || input.daily_cap === "" || typeof input.daily_cap === "undefined" ? null : Number(input.daily_cap);
  if (starts && isNaN(starts.getTime())) throw new AppError(400, "The start date isn't valid.");
  if (ends && isNaN(ends.getTime())) throw new AppError(400, "The end date isn't valid.");
  if (ends && ends.getTime() < Date.now() + 3600000) throw new AppError(400, "The end date must be at least an hour from now.");
  if (starts && ends && ends <= starts) throw new AppError(400, "The end date must be after the start date.");
  if (starts && starts.getTime() > Date.now() + 90 * 86400000) throw new AppError(400, "Start within the next 90 days.");
  if (cap !== null && (!Number.isInteger(cap) || cap < 1 || (slotsMax && cap > slotsMax))) throw new AppError(400, "The daily limit must be a whole number between 1 and the number of workers.");
  if (!starts && !ends && cap === null) return null;
  return { starts_at: starts, ends_at: ends, daily_cap: cap };
};

/** Throws if the campaign isn't running right now. */
const assertRunning = (task, now = new Date()) => {
  const s = task.schedule || {};
  if (s.starts_at && new Date(s.starts_at) > now) {
    throw new AppError(400, `This task opens on ${new Date(s.starts_at).toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })}.`);
  }
  if (s.ends_at && new Date(s.ends_at) <= now) throw new AppError(400, "This task has ended.");
};

/** Take one of today's places, or throw if today's are gone. Returns a release function. */
const takePlace = async (model, task, now = new Date()) => {
  const cap = task.schedule && task.schedule.daily_cap;
  if (!cap) return async () => null;
  const day = lagosDay(now);
  let ok = await model.findOneAndUpdate({ _id: task._id, "pace.day": day, "pace.count": { $lt: cap } }, { $inc: { "pace.count": 1 } });
  if (!ok) ok = await model.findOneAndUpdate({ _id: task._id, "pace.day": { $ne: day } }, { $set: { pace: { day, count: 1 } } });
  if (!ok) throw new AppError(400, "Today's places on this task are taken. Come back tomorrow.");
  return async () => model.updateOne({ _id: task._id, "pace.day": day, "pace.count": { $gt: 0 } }, { $inc: { "pace.count": -1 } });
};

/** Task-list filter: only campaigns running now and with places left today. */
const listFilter = (now = new Date()) => ({
  $and: [
    { $or: [{ "schedule.starts_at": null }, { "schedule.starts_at": { $exists: false } }, { "schedule.starts_at": { $lte: now } }] },
    { $or: [{ "schedule.ends_at": null }, { "schedule.ends_at": { $exists: false } }, { "schedule.ends_at": { $gt: now } }] },
    { $or: [{ "schedule.daily_cap": null }, { "schedule.daily_cap": { $exists: false } }, { "pace.day": { $ne: lagosDay(now) } }, { $expr: { $lt: ["$pace.count", "$schedule.daily_cap"] } }] },
  ],
});

module.exports = { clean, assertRunning, takePlace, listFilter, lagosDay };
