/**
 * Watermarked previews for creative entries, so employers can judge an entry
 * without being able to use it before they pay.
 *   images: resized to 1200px and covered with diagonal stripes and a "DH" mark
 *   audio:  a soft beep every 5 seconds, mono, lower quality
 *   video:  at most 854px, the same stripes over the picture, lower quality
 * Drawn with shapes, not text, so no fonts are needed on the server. Audio and
 * video need ffmpeg (set FFMPEG_PATH / FFPROBE_PATH if it isn't on PATH).
 */
const { execFile } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { AppError } = require("../middleware/error");
const queue = require("../queue");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
let sharpLib = false; // false = not tried yet
const sharp = () => { if (sharpLib === false) { try { sharpLib = require("sharp"); } catch { sharpLib = null; } } return sharpLib; };

const run = (bin, args, timeout = 120000) => new Promise((ok, fail) => {
  execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => (err ? fail(new Error(String(stderr || err.message).slice(0, 400))) : ok(stdout)));
});

/** Diagonal stripes and a "DH" monogram, as an SVG the size of the picture. */
function stripes(w, h) {
  const step = Math.max(60, Math.round(Math.min(w, h) / 6));
  let bands = "";
  for (let x = -h; x < w + h; x += step) bands += `<polygon points="${x},0 ${x + step / 3},0 ${x + step / 3 - h},${h} ${x - h},${h}" fill="white" fill-opacity="0.28"/>`;
  const c = Math.min(w, h) / 5;
  const mono = `<g transform="translate(${w / 2 - c},${h / 2 - c / 2})" fill="#B22222" fill-opacity="0.55"><rect x="0" y="0" width="${c / 5}" height="${c}"/><rect x="0" y="0" width="${c * 0.7}" height="${c / 5}"/><rect x="0" y="${c * 0.8}" width="${c * 0.7}" height="${c / 5}"/><rect x="${c * 0.6}" y="${c * 0.15}" width="${c / 5}" height="${c * 0.7}"/><rect x="${c}" y="0" width="${c / 5}" height="${c}"/><rect x="${c * 1.75}" y="0" width="${c / 5}" height="${c}"/><rect x="${c}" y="${c * 0.4}" width="${c * 0.95}" height="${c / 5}"/></g>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${bands}${mono}</svg>`);
}

async function withTemp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dh-media-"));
  try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

async function probe(file) {
  const out = String(await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], 30000));
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === "video");
  return { seconds: Math.round(Number(j.format && j.format.duration) * 10) / 10 || 0, width: v && v.width, height: v && v.height, hasAudio: (j.streams || []).some((s) => s.codec_type === "audio"), hasVideo: Boolean(v) };
}

const ext = (mime) => ({ "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" }[String(mime).split(";")[0]] || "bin");

/** Make the preview. Returns { buffer, mime, seconds } or throws AppError. */
async function make(entryType, file) {
  if (entryType === "image") {
    const s = sharp() as unknown as ((input: Buffer) => { rotate: () => { resize: (w: number, h: number, opts: Record<string, unknown>) => { toBuffer: () => Promise<Buffer> } }; metadata: () => Promise<{ width?: number; height?: number }>; composite: (inputs: Array<Record<string, unknown>>) => { jpeg: (opts: Record<string, unknown>) => { toBuffer: () => Promise<Buffer> } }; png: () => { toBuffer: () => Promise<Buffer> } }) | null;
    if (!s) throw new AppError(503, "Image entries aren't available right now. Please try again later.");
    try {
      const base = await s(file.buffer).rotate().resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).toBuffer();
      const m = await s(base).metadata();
      const buffer = await s(base).composite([{ input: stripes(m.width, m.height) }]).jpeg({ quality: 70 }).toBuffer();
      return { buffer, mime: "image/jpeg", seconds: null };
    } catch {
      throw new AppError(400, "That image couldn't be read. Send a JPG, PNG or WebP.");
    }
  }
  return withTemp(async (dir) => {
    const id = crypto.randomBytes(6).toString("hex");
    const src = path.join(dir, `in-${id}.${ext(file.mimetype)}`);
    await fs.writeFile(src, file.buffer);
    let info;
    try { info = await probe(src); } catch (e) {
      if (/ENOENT/.test(e.message)) throw new AppError(503, "Voice and video entries aren't available right now. Please try again later.");
      throw new AppError(400, "That file couldn't be read. Send an MP3, WAV or M4A recording, or an MP4 video.");
    }
    if (entryType === "audio") {
      if (!info.hasAudio) throw new AppError(400, "That file has no sound.");
      const out = path.join(dir, `out-${id}.mp3`);
      await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-f", "lavfi", "-i", "aevalsrc=0.15*sin(2*PI*880*t)*lt(mod(t\\,5)\\,0.3):s=44100",
        "-filter_complex", "[0:a]aformat=sample_rates=44100:channel_layouts=mono[a0];[1:a]aformat=sample_rates=44100:channel_layouts=mono[b];[a0][b]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[out]",
        "-map", "[out]", "-ac", "1", "-b:a", "64k", out]);
      return { buffer: await fs.readFile(out), mime: "audio/mpeg", seconds: info.seconds };
    }
    if (!info.hasVideo) throw new AppError(400, "That file has no video.");
    const k = Math.min(1, 854 / Math.max(info.width, info.height));
    const W = Math.max(2, Math.round((info.width * k) / 2) * 2);
    const H = Math.max(2, Math.round((info.height * k) / 2) * 2);
    const s = sharp() as unknown as ((input: Buffer) => { rotate: () => { resize: (w: number, h: number, opts: Record<string, unknown>) => { toBuffer: () => Promise<Buffer> } }; metadata: () => Promise<{ width?: number; height?: number }>; composite: (inputs: Array<Record<string, unknown>>) => { jpeg: (opts: Record<string, unknown>) => { toBuffer: () => Promise<Buffer> } }; png: () => { toBuffer: () => Promise<Buffer> } }) | null;
    if (!s) throw new AppError(503, "Video entries aren't available right now. Please try again later.");
    const overlay = path.join(dir, `ov-${id}.png`);
    await fs.writeFile(overlay, await s(stripes(W, H)).png().toBuffer());
    const out = path.join(dir, `out-${id}.mp4`);
    await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-i", overlay, "-filter_complex", `[0:v]scale=${W}:${H}[v];[v][1:v]overlay=0:0[out]`,
      "-map", "[out]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "32", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out], 300000);
    return { buffer: await fs.readFile(out), mime: "video/mp4", seconds: info.seconds };
  });
}

async function processQueuedJob(payload) {
  if (!payload || !payload.entryType) {
    throw new Error("Invalid media-preview job payload.");
  }

  const filePayload = payload.file || {};
  const rawBase64 = filePayload.bufferBase64 || payload.bufferBase64;
  const buffer = Buffer.isBuffer(filePayload.buffer)
    ? filePayload.buffer
    : rawBase64
      ? Buffer.from(rawBase64, "base64")
      : null;

  if (!buffer) {
    throw new Error("Missing media buffer in media-preview job.");
  }

  const result = await make(payload.entryType, {
    mimetype: filePayload.mimetype || payload.mimetype,
    originalname: filePayload.originalname || payload.originalname,
    buffer,
  });

  const storeKey = payload.previewKey || payload.storeKey;
  if (storeKey && result?.buffer) {
    await require("./mediaStore").putBuffer(storeKey, result.buffer, result.mime);
  }

  return result;
}

async function enqueuePreview(payload, inlineFallback) {
  const filePayload = payload?.file || {};
  const serializablePayload = {
    ...payload,
    ...(payload?.file
      ? {
          file: {
            mimetype: filePayload.mimetype,
            originalname: filePayload.originalname,
            bufferBase64: Buffer.isBuffer(filePayload.buffer)
              ? filePayload.buffer.toString("base64")
              : filePayload.bufferBase64,
          },
        }
      : {}),
  };

  const fallback =
    typeof inlineFallback === "function"
      ? () => inlineFallback(payload)
      : () => processQueuedJob(serializablePayload);

  return queue.enqueue("media-preview", serializablePayload, fallback);
}

module.exports = { make, probe, stripes, ext, enqueuePreview, processQueuedJob };
