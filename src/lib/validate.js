import { z } from 'zod';
import { badRequest, notFound } from './errors.js';

// Check data against a zod schema. Throws a 400 that lists every problem.
export function check(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message }));
  throw badRequest('Some fields are missing or wrong', details);
}

export const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const isId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

// A badly shaped id can never match anything, so it is simply "not found".
export function checkId(value, what) {
  if (!isId(value)) throw notFound(what);
  return value.toLowerCase();
}
