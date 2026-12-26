import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { ApiError, forbidden } from './errors.js';

export const makeToken = (id, role) =>
  jwt.sign({ role }, config.jwtSecret, { subject: String(id), expiresIn: config.jwtLife, algorithm: 'HS256' });

function readUser(token) {
  if (!token) throw new ApiError(401, 'NOT_LOGGED_IN', 'Send your token as: Authorization: Bearer <token>');
  try {
    const { sub, role } = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return { id: sub, role };
  } catch {
    throw new ApiError(401, 'BAD_TOKEN', 'This token is wrong or has expired');
  }
}

const headerToken = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];

export function needLogin(req, res, next) {
  req.user = readUser(headerToken(req));
  next();
}

// Browsers cannot set headers on an EventSource, so live tracking also takes ?token=
export function needLoginForStream(req, res, next) {
  const fromQuery = typeof req.query.token === 'string' ? req.query.token : undefined;
  req.user = readUser(headerToken(req) || fromQuery);
  next();
}

export const needRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) throw forbidden(`Only these roles can do this: ${roles.join(', ')}`);
  next();
};
