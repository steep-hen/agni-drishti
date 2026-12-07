import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Router } from 'express';

// Use Node 22+ built-in SQLite (same driver and database as historical.ts)
let DatabaseSyncClass: any = null;
try {
  const sqliteModule = await import('node:sqlite');
  DatabaseSyncClass = sqliteModule.DatabaseSync;
} catch {
  console.warn('node:sqlite unavailable in this Node runtime');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, '..', '..', 'data', 'historical', 'detections.db');

let db: any = null;

function getDb() {
  if (db) return db;
  if (!DatabaseSyncClass) {
    throw new Error('SQLite driver (node:sqlite) is not available');
  }
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  db = new DatabaseSyncClass(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_decisions (
      episode_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      classification TEXT,
      confidence REAL,
      notes TEXT,
      direct_alert_sent INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,
      analyst_id TEXT,
      decision_timestamp TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS review_escalations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      episode_id TEXT NOT NULL,
      escalation_reason TEXT NOT NULL,
      escalated_by TEXT,
      escalated_to TEXT NOT NULL DEFAULT 'Senior Imagery Specialist',
      status TEXT NOT NULL DEFAULT 'OPEN',
      escalated_at TEXT NOT NULL,
      resolved_at TEXT,
      resolution_notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_review_decisions_status ON review_decisions(status);
    CREATE INDEX IF NOT EXISTS idx_review_escalations_episode ON review_escalations(episode_id);
    CREATE INDEX IF NOT EXISTS idx_review_escalations_status ON review_escalations(status);
  `);
  return db;
}

// Initialize tables on module load
try {
  getDb();
  console.log('Initialized review_decisions and review_escalations tables in detections.db');
} catch (err) {
  console.error('Failed to initialize review tables:', err);
}

export interface ReviewDecisionRecord {
  episode_id: string;
  status: 'CONFIRMED' | 'REJECTED_GLINT' | 'ESCALATED' | 'AWAITING VERIFICATION';
  classification: string | null;
  confidence: number | null;
  notes: string | null;
  direct_alert_sent: number;
  rejection_reason: string | null;
  analyst_id: string | null;
  decision_timestamp: string;
  updated_at: string;
}

export interface ReviewEscalationRecord {
  id: number;
  episode_id: string;
  escalation_reason: string;
  escalated_by: string | null;
  escalated_to: string;
  status: 'OPEN' | 'RESOLVED';
  escalated_at: string;
  resolved_at: string | null;
  resolution_notes: string | null;
}

export function getAllReviewDecisions(): ReviewDecisionRecord[] {
  const conn = getDb();
  return conn.prepare('SELECT * FROM review_decisions ORDER BY updated_at DESC').all() as ReviewDecisionRecord[];
}

export function getAllEscalations(): ReviewEscalationRecord[] {
  const conn = getDb();
  return conn.prepare('SELECT * FROM review_escalations ORDER BY escalated_at DESC, id DESC').all() as ReviewEscalationRecord[];
}

export function getReviewDecisionsMap(): Map<string, ReviewDecisionRecord & { latest_escalation?: ReviewEscalationRecord }> {
  const decisions = getAllReviewDecisions();
  const escalations = getAllEscalations();
  const escByEp = new Map<string, ReviewEscalationRecord>();
  for (const esc of escalations) {
    if (!escByEp.has(esc.episode_id)) {
      escByEp.set(esc.episode_id, esc);
    }
  }
  const map = new Map<string, ReviewDecisionRecord & { latest_escalation?: ReviewEscalationRecord }>();
  for (const dec of decisions) {
    map.set(dec.episode_id, {
      ...dec,
      latest_escalation: escByEp.get(dec.episode_id),
    });
  }
  return map;
}

export function getReviewStats() {
  const conn = getDb();
  const counts = conn.prepare(`
    SELECT
      SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed_count,
      SUM(CASE WHEN status = 'REJECTED_GLINT' THEN 1 ELSE 0 END) AS rejected_count,
      SUM(CASE WHEN status = 'ESCALATED' THEN 1 ELSE 0 END) AS escalated_count,
      COUNT(*) AS total_decisions
    FROM review_decisions
  `).get() as {
    confirmed_count: number | null;
    rejected_count: number | null;
    escalated_count: number | null;
    total_decisions: number | null;
  };

  const openEsc = conn.prepare(`SELECT COUNT(*) AS cnt FROM review_escalations WHERE status = 'OPEN'`).get() as { cnt: number };

  return {
    confirmedCount: counts?.confirmed_count || 0,
    rejectedCount: counts?.rejected_count || 0,
    escalatedCount: counts?.escalated_count || 0,
    totalDecisions: counts?.total_decisions || 0,
    openEscalationsCount: openEsc?.cnt || 0,
  };
}

export const reviewsRouter = Router();

// GET /api/reviews — fetch all saved review decisions, escalations, and stats
reviewsRouter.get('/', (_req, res) => {
  try {
    const decisions = getAllReviewDecisions();
    const escalations = getAllEscalations();
    const stats = getReviewStats();
    res.json({ decisions, escalations, stats });
  } catch (err: any) {
    console.error('GET /api/reviews error:', err);
    res.status(500).json({ error: err.message || 'Failed to load review decisions' });
  }
});

// GET /api/reviews/escalations — fetch all escalated incidents
reviewsRouter.get('/escalations', (_req, res) => {
  try {
    const escalations = getAllEscalations();
    const decisions = getReviewDecisionsMap();
    const enriched = escalations.map((esc) => ({
      ...esc,
      decision: decisions.get(esc.episode_id) || null,
    }));
    res.json({ escalations: enriched });
  } catch (err: any) {
    console.error('GET /api/reviews/escalations error:', err);
    res.status(500).json({ error: err.message || 'Failed to load escalations' });
  }
});

// GET /api/reviews/episode/:episodeId — fetch saved decision & escalation history for one episode
reviewsRouter.get('/episode/:episodeId', (req, res) => {
  try {
    const conn = getDb();
    const { episodeId } = req.params;
    const decision = conn.prepare('SELECT * FROM review_decisions WHERE episode_id = ?').get(episodeId) || null;
    const escalations = conn.prepare('SELECT * FROM review_escalations WHERE episode_id = ? ORDER BY escalated_at DESC').all(episodeId);
    res.json({ decision, escalations });
  } catch (err: any) {
    console.error('GET /api/reviews/episode/:episodeId error:', err);
    res.status(500).json({ error: err.message || 'Failed to load episode review' });
  }
});

// POST /api/reviews/confirm — confirm an incident classification
reviewsRouter.post('/confirm', (req, res) => {
  try {
    const { episodeId, classification, confidence, notes, directAlert, analystId } = req.body || {};

    if (!episodeId || typeof episodeId !== 'string' || !episodeId.trim()) {
      return res.status(400).json({ error: 'episodeId is required' });
    }
    if (!classification || typeof classification !== 'string' || !classification.trim()) {
      return res.status(400).json({ error: 'classification is required' });
    }

    const numConf = Number(confidence);
    if (Number.isNaN(numConf) || numConf < 0 || numConf > 100) {
      return res.status(400).json({ error: 'confidence must be a number between 0 and 100' });
    }

    const conn = getDb();
    const now = new Date().toISOString();
    const cleanId = episodeId.trim();

    conn.prepare(`
      INSERT INTO review_decisions (
        episode_id, status, classification, confidence, notes,
        direct_alert_sent, rejection_reason, analyst_id, decision_timestamp, updated_at
      ) VALUES (?, 'CONFIRMED', ?, ?, ?, ?, NULL, ?, ?, ?)
      ON CONFLICT(episode_id) DO UPDATE SET
        status = 'CONFIRMED',
        classification = excluded.classification,
        confidence = excluded.confidence,
        notes = excluded.notes,
        direct_alert_sent = excluded.direct_alert_sent,
        rejection_reason = NULL,
        analyst_id = excluded.analyst_id,
        decision_timestamp = excluded.decision_timestamp,
        updated_at = excluded.updated_at
    `).run(
      cleanId,
      classification.trim(),
      numConf,
      typeof notes === 'string' ? notes.trim() : '',
      directAlert ? 1 : 0,
      typeof analystId === 'string' ? analystId.trim() : 'ANALYST',
      now,
      now
    );

    // If this episode had an open escalation (second-level review), mark it resolved
    conn.prepare(`
      UPDATE review_escalations
      SET status = 'RESOLVED', resolved_at = ?, resolution_notes = ?
      WHERE episode_id = ? AND status = 'OPEN'
    `).run(now, `Confirmed as ${classification.trim()}`, cleanId);

    const decision = conn.prepare('SELECT * FROM review_decisions WHERE episode_id = ?').get(cleanId);
    const stats = getReviewStats();
    res.json({ success: true, decision, stats });
  } catch (err: any) {
    console.error('POST /api/reviews/confirm error:', err);
    res.status(500).json({ error: err.message || 'Failed to save confirmation' });
  }
});

// POST /api/reviews/reject — mark an incident as glint / reject
reviewsRouter.post('/reject', (req, res) => {
  try {
    const { episodeId, reason, confidence, notes, analystId } = req.body || {};

    if (!episodeId || typeof episodeId !== 'string' || !episodeId.trim()) {
      return res.status(400).json({ error: 'episodeId is required' });
    }

    const rejectionReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim()
        : 'Sensor Glint — Solar Artifact (Rejected)';

    const numConf = confidence !== undefined && confidence !== null ? Number(confidence) : 5;
    if (Number.isNaN(numConf) || numConf < 0 || numConf > 100) {
      return res.status(400).json({ error: 'confidence must be between 0 and 100' });
    }

    const conn = getDb();
    const now = new Date().toISOString();
    const cleanId = episodeId.trim();

    conn.prepare(`
      INSERT INTO review_decisions (
        episode_id, status, classification, confidence, notes,
        direct_alert_sent, rejection_reason, analyst_id, decision_timestamp, updated_at
      ) VALUES (?, 'REJECTED_GLINT', ?, ?, ?, 0, ?, ?, ?, ?)
      ON CONFLICT(episode_id) DO UPDATE SET
        status = 'REJECTED_GLINT',
        classification = excluded.classification,
        confidence = excluded.confidence,
        notes = excluded.notes,
        direct_alert_sent = 0,
        rejection_reason = excluded.rejection_reason,
        analyst_id = excluded.analyst_id,
        decision_timestamp = excluded.decision_timestamp,
        updated_at = excluded.updated_at
    `).run(
      cleanId,
      rejectionReason,
      numConf,
      typeof notes === 'string' ? notes.trim() : 'Marked as solar glint / sensor artifact.',
      rejectionReason,
      typeof analystId === 'string' ? analystId.trim() : 'ANALYST',
      now,
      now
    );

    // Resolve any open escalation if rejected during second-level review
    conn.prepare(`
      UPDATE review_escalations
      SET status = 'RESOLVED', resolved_at = ?, resolution_notes = ?
      WHERE episode_id = ? AND status = 'OPEN'
    `).run(now, `Rejected: ${rejectionReason}`, cleanId);

    const decision = conn.prepare('SELECT * FROM review_decisions WHERE episode_id = ?').get(cleanId);
    const stats = getReviewStats();
    res.json({ success: true, decision, stats });
  } catch (err: any) {
    console.error('POST /api/reviews/reject error:', err);
    res.status(500).json({ error: err.message || 'Failed to save rejection' });
  }
});

// POST /api/reviews/escalate — escalate an incident for second-level review
reviewsRouter.post('/escalate', (req, res) => {
  try {
    const { episodeId, reason, escalatedBy, escalatedTo, notes } = req.body || {};

    if (!episodeId || typeof episodeId !== 'string' || !episodeId.trim()) {
      return res.status(400).json({ error: 'episodeId is required' });
    }
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({ error: 'escalation reason is required' });
    }

    const conn = getDb();
    const now = new Date().toISOString();
    const cleanId = episodeId.trim();
    const cleanReason = reason.trim();
    const targetReviewer =
      typeof escalatedTo === 'string' && escalatedTo.trim()
        ? escalatedTo.trim()
        : 'Senior Imagery Specialist';
    const actor = typeof escalatedBy === 'string' && escalatedBy.trim() ? escalatedBy.trim() : 'ANALYST';

    const insertEsc = conn.prepare(`
      INSERT INTO review_escalations (
        episode_id, escalation_reason, escalated_by, escalated_to, status, escalated_at
      ) VALUES (?, ?, ?, ?, 'OPEN', ?)
    `).run(cleanId, cleanReason, actor, targetReviewer, now);

    const existing = conn.prepare('SELECT classification, confidence FROM review_decisions WHERE episode_id = ?').get(cleanId) as
      | { classification: string | null; confidence: number | null }
      | undefined;

    conn.prepare(`
      INSERT INTO review_decisions (
        episode_id, status, classification, confidence, notes,
        direct_alert_sent, rejection_reason, analyst_id, decision_timestamp, updated_at
      ) VALUES (?, 'ESCALATED', ?, ?, ?, 0, NULL, ?, ?, ?)
      ON CONFLICT(episode_id) DO UPDATE SET
        status = 'ESCALATED',
        notes = excluded.notes,
        analyst_id = excluded.analyst_id,
        decision_timestamp = excluded.decision_timestamp,
        updated_at = excluded.updated_at
    `).run(
      cleanId,
      existing?.classification || null,
      existing?.confidence ?? null,
      typeof notes === 'string' && notes.trim() ? notes.trim() : cleanReason,
      actor,
      now,
      now
    );

    const decision = conn.prepare('SELECT * FROM review_decisions WHERE episode_id = ?').get(cleanId);
    const escalation = conn.prepare('SELECT * FROM review_escalations WHERE id = ?').get(insertEsc.lastInsertRowid);
    const stats = getReviewStats();
    res.json({ success: true, decision, escalation, stats });
  } catch (err: any) {
    console.error('POST /api/reviews/escalate error:', err);
    res.status(500).json({ error: err.message || 'Failed to escalate incident' });
  }
});
