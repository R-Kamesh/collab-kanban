const { z } = require('zod');
const { AppError, formatZodIssues } = require('./errorHandler');

/* ----------------------------- Shared schemas ----------------------------- */

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

/** Query-string boolean: "true"/"1" -> true, "false"/"0"/absent -> false. */
const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((value) => value === 'true' || value === '1');

const email = z.string().trim().toLowerCase().email('Invalid email address').max(254);

const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a number');

/* ------------------------------- Middleware ------------------------------- */

const LOCATIONS = ['params', 'query', 'body'];

/**
 * Validate and coerce request parts with zod. Parsed (stripped/transformed) data replaces
 * the raw input so controllers only ever see validated values.
 *
 *   router.patch('/:taskId', validate({ params: z.object({ taskId: objectId }), body: schema }), handler)
 */
function validate(schemas) {
  const unknown = Object.keys(schemas).filter((key) => !LOCATIONS.includes(key));
  if (unknown.length > 0) {
    throw new Error(`validate(): unsupported request locations: ${unknown.join(', ')}`);
  }

  return (req, _res, next) => {
    const issues = [];

    for (const location of LOCATIONS) {
      const schema = schemas[location];
      if (!schema) continue;

      const result = schema.safeParse(req[location] === undefined ? {} : req[location]);
      if (result.success) {
        if (location === 'query') {
          // Express 4 exposes req.query as a writable property; define explicitly for safety.
          Object.defineProperty(req, 'query', {
            value: result.data,
            writable: true,
            configurable: true,
            enumerable: true,
          });
        } else {
          req[location] = result.data;
        }
      } else {
        issues.push(...formatZodIssues(result.error, location));
      }
    }

    if (issues.length > 0) {
      return next(new AppError('Validation failed', 400, 'VALIDATION_ERROR', issues));
    }
    return next();
  };
}

module.exports = {
  z,
  validate,
  objectId,
  booleanString,
  email,
  password,
};
