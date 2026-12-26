import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { ApiError } from '../lib/errors.js';

const hmac = (seconds, rawBody) =>
  createHmac('sha256', config.webhookSecret).update(`${seconds}.`).update(rawBody).digest();

export function sign(rawBody, seconds = Math.floor(Date.now() / 1000)) {
  return `t=${seconds},v1=${hmac(seconds, rawBody).toString('hex')}`;
}

// Throws unless the header was made with our secret, for this exact body, in the last 5 minutes.
export function checkSignature(header, rawBody) {
  const reject = (message) => new ApiError(401, 'BAD_SIGNATURE', message);

  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec((header || '').trim());
  if (!match) throw reject('X-Signature is missing or has the wrong format');
  const [, seconds, hex] = match;

  // timingSafeEqual takes the same time for right and wrong guesses, so it leaks nothing.
  if (!timingSafeEqual(Buffer.from(hex, 'hex'), hmac(seconds, rawBody))) throw reject('The signature is wrong');

  // Checked after the signature: a real but old message is a replay.
  const age = Math.abs(Date.now() / 1000 - Number(seconds));
  if (age > config.webhookMaxAgeSeconds) throw reject('This event is too old');
}
