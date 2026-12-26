// Turns tool results into an answer without any AI, and checks answers that the AI wrote.

const STATUS_TEXT = {
  PLACED: 'has been placed and is waiting for the restaurant to accept it',
  ACCEPTED: 'has been accepted and the restaurant is cooking it',
  READY: 'is cooked and ready at the restaurant',
  PICKED_UP: 'has been picked up and the rider is on the way to you',
  DELIVERED: 'has been delivered',
  CANCELLED: 'was cancelled',
};

export function writeAnswer(facts) {
  const { get_order_status: info, get_delay_reason: delay } = facts;
  const { status } = info;
  const parts = [`Your order ${STATUS_TEXT[status]} (status: ${status}).`];

  if (status === 'PLACED' && info.payment_status !== 'PAID') parts.push('We have not received the payment yet.');
  if (status === 'READY') parts.push(info.rider_assigned ? 'A rider is coming to collect it.' : 'We are looking for a rider.');
  if (info.rider_online === false) parts.push('We have not heard from the rider for a while.');
  else if (info.rider_distance_km !== null) {
    parts.push(`The rider is about ${info.rider_distance_km} km from ${status === 'PICKED_UP' ? 'you' : 'the restaurant'}.`);
  }
  if (info.eta_minutes !== null) parts.push(`It should reach you in about ${info.eta_minutes} minutes.`);

  if (info.payment_status === 'REFUND_DUE') parts.push('Your money will be refunded.');

  if (delay && status !== 'CANCELLED') {
    if (delay.is_late) {
      const verb = status === 'DELIVERED' ? 'It was' : 'It is';
      parts.push(`${verb} late by about ${delay.late_by_minutes} minutes. Reason: ${delay.explanation}`);
    } else {
      parts.push(status === 'DELIVERED' ? 'It was not late.' : 'It is not late. It is still within the time we promised.');
    }
  }
  return parts.join(' ');
}

// The normal order of steps. A cancelled order is not on this path.
const PATH = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

// Words that claim a step has happened, even when the status code is not used.
const CLAIMS = {
  ACCEPTED: /\b(was|is|been|has) accepted\b|\b(is|are) (cooking|preparing)\b/i,
  READY: /\b(is|are|was) (now )?(ready|cooked)\b/i,
  PICKED_UP: /\bpicked[ _]up\b|\bon (its|the|their|his|her) way to you\b|\bout for delivery\b/i,
  DELIVERED: /\b(has|have|was|is|been|already|got)\s+(already\s+)?(been\s+)?(delivered|arrived)\b|\bdelivered (at|on|to you)\b/i,
  CANCELLED: /\bcancell?ed\b/i,
};
const SAYS_LATE = /\b(is|was|running|are) (\w+ )?(late|delayed)\b/i;
const SAYS_NOT_LATE = /\bnot (\w+ )?(late|delayed)\b|\bon time\b/i;

// Is this AI answer backed by the facts? If not, we throw it away and use writeAnswer.
// It is strict on purpose: throwing away a good answer is fine, sending a wrong one is not.
//  - it must say the real status code, and no other status code
//  - it must not claim a step that has not happened yet
//  - it may only talk about delays after checking for a delay
//  - every number in it must come from the tool results
export function isBackedByFacts(answer, facts) {
  const { status: real, order_id: orderId } = facts.get_order_status;
  const codes = answer.match(/\b(PLACED|ACCEPTED|READY|PICKED_UP|DELIVERED|CANCELLED)\b/g) || [];
  if (!codes.includes(real) || codes.some((code) => code !== real)) return false;

  for (const [status, words] of Object.entries(CLAIMS)) {
    const happened = status === real || (PATH.includes(status) && PATH.indexOf(status) < PATH.indexOf(real));
    if (!happened && words.test(answer)) return false;
  }

  const delay = facts.get_delay_reason;
  if (!delay && /\b(late|delay\w*|on time)\b/i.test(answer)) return false;
  if (delay && !delay.is_late && SAYS_LATE.test(answer) && !SAYS_NOT_LATE.test(answer)) return false;
  if (delay && delay.is_late && SAYS_NOT_LATE.test(answer)) return false;

  const known = new Set(JSON.stringify(facts).replaceAll(orderId, '').match(/\d+(\.\d+)?/g) || []);
  const used = answer.replaceAll(orderId, '').match(/\d+(\.\d+)?/g) || [];
  return used.every((n) => known.has(n));
}
