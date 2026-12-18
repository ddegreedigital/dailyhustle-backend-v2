const xss = require('xss');

function isObject(val) {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function sanitize(input) {
  if (Array.isArray(input)) {
    return input.map(sanitize);
  } else if (isObject(input)) {
    const clean = {};
    for (const key in input) {
      if (
        key.startsWith('$') || 
        key.includes('.') || 
        !Object.hasOwn(input, key)
      ) {
        continue; // Skip dangerous or inherited keys
      }
      clean[key] = sanitize(input[key]); // Recursively sanitize values
    }
    return clean;
  } else if (typeof input === 'string') {
    return xss(input); // Sanitize potential XSS strings
  }
  return input; // Return safe primitives
}

function sanitizeInPlace(target) {
  if (Array.isArray(target)) {
    for (let i = 0; i < target.length; i += 1) {
      if (typeof target[i] === 'string') {
        target[i] = xss(target[i]);
      } else if (target[i] && typeof target[i] === 'object') {
        sanitizeInPlace(target[i]);
      }
    }
    return;
  }

  if (isObject(target)) {
    for (const key of Object.keys(target)) {
      if (key.startsWith('$') || key.includes('.')) {
        delete target[key];
        continue;
      }
      const val = target[key];
      if (typeof val === 'string') {
        target[key] = xss(val);
      } else if (val && typeof val === 'object') {
        sanitizeInPlace(val);
      }
    }
  }
}

function sanitizeMiddleware(req, res, next) {
  if (req.body) req.body = sanitize({ ...req.body });
  if (req.params) req.params = sanitize({ ...req.params });
  if (req.query) {
    const cleanQuery = sanitize({ ...req.query });
    req.sanitizedQuery = cleanQuery;
    try {
      sanitizeInPlace(req.query);
      if (!Object.getOwnPropertyDescriptor(req, 'query')) {
        Object.defineProperty(req, 'query', {
          value: cleanQuery,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    } catch {
      // Ignore if req.query cannot be mutated or redefined
    }
  }
  next();
}

module.exports = sanitizeMiddleware;
