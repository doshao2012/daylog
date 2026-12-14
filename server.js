require('dotenv').config();

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3100;
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update(`daylog-secret-${APP_PASSWORD}`).digest('hex');
const DB_PATH = process.env.DB_PATH || './data/daylog.sqlite';

const COOKIE_NAME = 'daylog_session';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

// Simple in-memory login rate limiter (max 15 attempts per 15 min per IP)
const loginAttempts = new Map();
const MAX_ATTEMPTS = 15;
const WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    return { allowed: true };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearLoginAttempts(ip) {
  loginAttempts.delete(ip);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createSessionToken() {
  const expiresAt = Date.now() + SESSION_MAX_AGE_MS;
  const payload = `auth:${expiresAt}`;
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('hex');
  return `${payload}:${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split(':');
  if (parts.length !== 3 || parts[0] !== 'auth') return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;
  const payload = `${parts[0]}:${parts[1]}`;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('hex');
  return safeEqual(parts[2], expectedSig);
}

function isAuthEnabled() {
  return Boolean(APP_PASSWORD);
}

function requireAuth(req, res, next) {
  if (!isAuthEnabled()) return next();
  const token = req.cookies[COOKIE_NAME];
  if (verifySessionToken(token)) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

function getLocalTodayFallback() {
  // Default to Asia/Shanghai if client does not pass local date
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Auth routes
app.get('/api/auth/me', (req, res) => {
  if (!isAuthEnabled()) {
    return res.json({ authenticated: true, authEnabled: false });
  }
  const authenticated = verifySessionToken(req.cookies[COOKIE_NAME]);
  res.json({ authenticated, authEnabled: true });
});

app.post('/api/auth/login', (req, res) => {
  if (!isAuthEnabled()) {
    return res.json({ ok: true });
  }
  const ip = req.ip || 'unknown';
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    return res.status(429).json({
      error: `尝试次数过多，请 ${Math.ceil(rate.retryAfterSec / 60)} 分钟后再试`,
    });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!safeEqual(password, APP_PASSWORD)) {
    recordFailedLogin(ip);
    return res.status(401).json({ error: '密码不正确' });
  }

  clearLoginAttempts(ip);
  const token = createSessionToken();
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
    maxAge: SESSION_MAX_AGE_MS,
    path: '/',
  });
  res.json({ ok: true });
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

// Todo routes (all protected)
app.get('/api/todos', requireAuth, (req, res) => {
  const today = DATE_RE.test(req.query.today) ? req.query.today : getLocalTodayFallback();
  const data = db.getTodosForToday(today);
  res.json({ today, ...data });
});

app.post('/api/todos', requireAuth, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    return res.status(400).json({ error: '待办内容不能为空' });
  }
  if (text.length > 300) {
    return res.status(400).json({ error: '待办内容不能超过 300 字' });
  }
  const today = DATE_RE.test(req.body?.today) ? req.body.today : getLocalTodayFallback();
  const todo = db.insertTodo(text, today);
  res.status(201).json({ todo });
});

app.patch('/api/todos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的任务 ID' });
  }

  const fields = {};
  if (typeof req.body?.text === 'string') {
    const trimmed = req.body.text.trim();
    if (!trimmed) return res.status(400).json({ error: '待办内容不能为空' });
    if (trimmed.length > 300) return res.status(400).json({ error: '待办内容不能超过 300 字' });
    fields.text = trimmed;
  }
  if (typeof req.body?.completed === 'boolean') {
    fields.completed = req.body.completed;
    fields.completedDate = DATE_RE.test(req.body?.today)
      ? req.body.today
      : getLocalTodayFallback();
  }

  const updated = db.updateTodo(id, fields);
  if (!updated) {
    return res.status(404).json({ error: '任务不存在' });
  }
  res.json({ todo: updated });
});

app.delete('/api/todos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '无效的任务 ID' });
  }
  const ok = db.deleteTodo(id);
  if (!ok) {
    return res.status(404).json({ error: '任务不存在' });
  }
  res.json({ ok: true });
});

// Calendar routes
app.get('/api/calendar/month', requireAuth, (req, res) => {
  const fallbackMonth = getLocalTodayFallback().slice(0, 7);
  const month = MONTH_RE.test(req.query.month) ? req.query.month : fallbackMonth;
  const summary = db.getMonthSummary(month);
  res.json({ month, ...summary });
});

app.get('/api/calendar/day', requireAuth, (req, res) => {
  const date = DATE_RE.test(req.query.date) ? req.query.date : getLocalTodayFallback();
  const items = db.getCompletedByDate(date);
  res.json({ date, items });
});

// Static assets
app.use(express.static(path.join(__dirname, 'public')));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function start() {
  await db.initDb(DB_PATH);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Daylog running at http://localhost:${PORT}`);
    if (!isAuthEnabled()) {
      console.log('Warning: APP_PASSWORD is not set; authentication is disabled.');
    }
  });
}

start().catch((err) => {
  console.error('Failed to start Daylog:', err);
  process.exit(1);
});
