/**
 * Campaign text from employers is shown to workers and staff. Keep simple
 * formatting, drop anything that could run code (scripts, event handlers,
 * javascript: links, iframes). Titles are plain text.
 */
const sanitizeHtml = require("sanitize-html");

const RICH = {
  allowedTags: ["b", "strong", "i", "em", "u", "p", "br", "ul", "ol", "li", "a", "h3", "h4", "h5", "blockquote", "span", "div"],
  allowedAttributes: { a: ["href"] },
  allowedSchemes: ["https", "http", "mailto", "tel"],
  disallowedTagsMode: "discard",
};

const rich = (v) => (typeof v === "string" ? sanitizeHtml(v, RICH) : v);
const plain = (v) => (typeof v === "string" ? sanitizeHtml(v, { allowedTags: [], allowedAttributes: {} }).trim() : v);

/** Clean the text fields of a campaign in place. */
const campaign = (p) => {
  if (!p || typeof p !== "object") return p;
  if ("title" in p) p.title = plain(p.title);
  if ("description" in p) p.description = rich(p.description);
  if ("instructions" in p) p.instructions = rich(p.instructions);
  if (Array.isArray(p.closed_review_options)) p.closed_review_options = p.closed_review_options.map(plain);
  return p;
};

module.exports = { rich, plain, campaign };
