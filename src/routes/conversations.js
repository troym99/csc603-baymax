const express = require('express');
const requireAuth = require('../middleware/requireAuth');
const { query } = require('../db');

const router = express.Router();
router.use(requireAuth);

// Past conversations for the sidebar, newest first.
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT id, title, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 30',
      [req.user.id]
    );
    res.json({ conversations: rows });
  } catch (err) {
    next(err);
  }
});

// All messages in one conversation (only if it belongs to the logged-in user).
router.get('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(404).json({ error: 'Not found' });
    const conv = await query('SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    if (conv.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const { rows } = await query(
      'SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY id',
      [id]
    );
    res.json({ conversation: conv.rows[0], messages: rows });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(404).json({ error: 'Not found' });
    await query('DELETE FROM conversations WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
