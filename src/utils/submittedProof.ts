/**
 * Query filter and check for submissions that actually have proof attached.
 * Older submissions created before `submission_progress` was consistently set
 * may remain at "STARTED" (or unset) even though `src` or `link_proofs` exist.
 */
const SUBMITTED_PROOF_OR = [
  { submission_progress: "UPLOADED_PROOF" },
  { src: { $exists: true, $nin: [null, "", {}, []] } },
  { "link_proofs.0": { $exists: true } },
];

const hasSubmittedProof = (
  doc:
    | {
        submission_progress?: unknown;
        src?: unknown;
        link_proofs?: unknown;
      }
    | null
    | undefined,
): boolean => {
  if (!doc) return false;
  if (doc.submission_progress === "UPLOADED_PROOF") return true;
  if (Array.isArray(doc.link_proofs) && doc.link_proofs.length > 0) return true;
  const src = doc.src;
  if (typeof src === "string") return src.trim().length > 0;
  if (Array.isArray(src)) return src.length > 0;
  if (src && typeof src === "object") return Object.keys(src).length > 0;
  return false;
};

module.exports = { SUBMITTED_PROOF_OR, hasSubmittedProof };
