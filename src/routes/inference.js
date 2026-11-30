const express = require('express');
const rateLimit = require('express-rate-limit');
const requireAuth = require('../middleware/requireAuth');
const { generateAIResponse } = require('../services/inference');
const { pool, query } = require('../db');

const router = express.Router();

// Each model call costs money, so: logged-in users only, and a cap per user.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user.id),
  message: { error: 'Too many messages, please wait a few minutes' },
});

router.post('/generate', requireAuth, limiter, async (req, res) => {
  const message = req.body?.message;

  if (typeof message != 'string' ||
      message.trim().length === 0 ||
      message.length > 2000
  ) {
    return res.status(400).json({
      error: 'Invalid message'
    });
  }

  // Continue an existing conversation (must belong to this user), or start a new one.
  let conversationId = req.body?.conversationId;
  try {
    if (conversationId != null) {
      conversationId = Number(conversationId);
      const owned = Number.isInteger(conversationId)
        ? await query('SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2', [conversationId, req.user.id])
        : { rows: [] };
      if (owned.rows.length === 0) {
        return res.status(404).json({ error: 'Conversation not found' });
      }
    }

    // Last 3 exchanges of this conversation (6 messages) give the model its context.
    let history = [];
    if (conversationId != null) {
      const prior = await query(
        'SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 6',
        [conversationId]
      );
      history = prior.rows.reverse();
      while (history.length && history[0].role !== 'user') history.shift();
    }

    const result = await generateAIResponse(message, history);

    // Save only after the model answered, so a failed reply leaves no half-saved chat.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (conversationId == null) {
        const title = message.trim().replace(/\s+/g, ' ').slice(0, 60);
        const created = await client.query(
          'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id',
          [req.user.id, title]
        );
        conversationId = created.rows[0].id;
      }
      await client.query(
        'INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3), ($1, $4, $5)',
        [conversationId, 'user', message, 'assistant', result.message]
      );
      await client.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [conversationId]);
      await client.query('COMMIT');
    } catch (dbErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw dbErr;
    } finally {
      client.release();
    }

    res.json({ ...result, conversationId });
  } catch (error) {
    console.error('AI inference error: ', error);

    res.status(502).json({
      error: 'Baymax is unavailable'
    });
  }
});

module.exports = router;