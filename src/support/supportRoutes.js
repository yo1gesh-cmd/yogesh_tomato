import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { Order } from '../models/index.js';
import { needLogin } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { check } from '../lib/validate.js';
import { getOrderFor } from '../orders/orderService.js';
import { askAi } from './askAi.js';
import { TOOLS } from './tools.js';
import { isBackedByFacts, writeAnswer } from './writeAnswer.js';

export const supportRoutes = Router();

const askSchema = z.object({
  question: z.string().trim().min(1).max(500),
  order_id: z.string().optional(),
});

// Which order is the question about? The one given, or one named in the question,
// or the newest order that is still going, or simply the newest.
async function findOrder(user, orderId, question) {
  const wanted = orderId ?? question.match(/\b[0-9a-f]{24}\b/i)?.[0];
  if (wanted) return getOrderFor(user, wanted);
  if (user.role === 'admin') return null;
  const mine = { [`${user.role}_id`]: user.id };
  return (
    (await Order.findOne({ ...mine, status: { $nin: ['DELIVERED', 'CANCELLED'] } }).sort({ created_at: -1 }).lean()) ||
    Order.findOne(mine).sort({ created_at: -1 }).lean()
  );
}

const asksAboutDelay = (question) => /\b(late|delay\w*|slow|long|why|waiting)\b/i.test(question);

supportRoutes.post('/ask', needLogin, limit(60), async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { question, order_id: givenId } = check(askSchema, {
    question: body.question ?? body.message,
    order_id: body.order_id ?? body.orderId,
  });

  const order = await findOrder(req.user, givenId, question);
  if (!order) {
    const answer = req.user.role === 'admin' ? 'Please send the order_id.' : 'You have no orders yet.';
    return res.json({ answer, order_id: null, status: null, tools_used: [], answered_by: 'rules' });
  }
  const orderId = String(order._id);

  // The order id is fixed here on the server. The AI cannot use a tool on any other order.
  const facts = {};
  const runTool = async (name) => {
    if (!Object.hasOwn(TOOLS, name)) return { error: 'No such tool' };
    facts[name] ??= await TOOLS[name](req.user, orderId);
    return facts[name];
  };

  let answer = '';
  if (config.groqApiKey) {
    answer = await askAi(question, orderId, runTool).catch((err) => {
      console.error('AI support failed, using rules instead:', err.message);
      return '';
    });
  }

  await runTool('get_order_status');
  const missedDelay = asksAboutDelay(question) && !facts.get_delay_reason; // the AI should have checked this
  const aiIsGood = Boolean(answer) && !missedDelay && isBackedByFacts(answer, facts);
  if (!aiIsGood) {
    if (missedDelay) await runTool('get_delay_reason');
    answer = writeAnswer(facts);
  }

  const status = facts.get_order_status;
  res.json({
    answer,
    order_id: orderId,
    status: status.status,
    eta_minutes: status.eta_minutes,
    delay: facts.get_delay_reason
      ? {
          is_late: facts.get_delay_reason.is_late,
          late_by_minutes: facts.get_delay_reason.late_by_minutes,
          reason: facts.get_delay_reason.reason,
        }
      : null,
    tools_used: Object.keys(facts),
    answered_by: aiIsGood ? 'ai' : 'rules',
  });
});
