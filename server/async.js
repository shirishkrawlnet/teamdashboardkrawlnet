// Express 4 does not catch errors thrown (or rejected) inside async route handlers.
// Wrapping a handler sends them to the error middleware, like synchronous errors.
const ah = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);

module.exports = { ah };
