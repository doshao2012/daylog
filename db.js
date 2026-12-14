const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

let db = null;
let dbFilePath = null;

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function persist() {
  if (!db || !dbFilePath) return;
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = `${dbFilePath}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, dbFilePath);
}

async function initDb(customPath) {
  dbFilePath = path.resolve(customPath || './data/daylog.sqlite');
  ensureDir(dbFilePath);

  const SQL = await initSqlJs();
  if (fs.existsSync(dbFilePath)) {
    const fileBuffer = fs.readFileSync(dbFilePath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      created_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      completed_date TEXT,
      completed_at TEXT
    );
  `);

  db.run(`CREATE INDEX IF NOT EXISTS idx_todos_completed ON todos (completed);`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_todos_completed_date ON todos (completed_date);`);
  persist();
  return db;
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function execute(sql, params = []) {
  db.run(sql, params);
  persist();
}

function insertTodo(text, createdDate) {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO todos (text, created_date, created_at, completed) VALUES (?, ?, ?, 0)`,
    [text, createdDate, now]
  );
  const row = queryOne(`SELECT * FROM todos WHERE id = last_insert_rowid()`);
  persist();
  return row;
}

function getTodosForToday(today) {
  // All incomplete todos automatically roll over to today
  const active = queryAll(
    `SELECT * FROM todos WHERE completed = 0 ORDER BY id DESC`
  );
  // Todos completed on today's date
  const completedToday = queryAll(
    `SELECT * FROM todos WHERE completed = 1 AND completed_date = ? ORDER BY completed_at DESC, id DESC`,
    [today]
  );
  return { active, completedToday };
}

function updateTodo(id, fields) {
  const existing = queryOne(`SELECT * FROM todos WHERE id = ?`, [id]);
  if (!existing) return null;

  const nextText = typeof fields.text === 'string' ? fields.text.trim() : existing.text;
  let nextCompleted = existing.completed;
  let nextCompletedDate = existing.completed_date;
  let nextCompletedAt = existing.completed_at;

  if (typeof fields.completed === 'boolean') {
    nextCompleted = fields.completed ? 1 : 0;
    if (fields.completed) {
      nextCompletedDate = fields.completedDate || existing.completed_date;
      nextCompletedAt = new Date().toISOString();
    } else {
      nextCompletedDate = null;
      nextCompletedAt = null;
    }
  }

  execute(
    `UPDATE todos SET text = ?, completed = ?, completed_date = ?, completed_at = ? WHERE id = ?`,
    [nextText, nextCompleted, nextCompletedDate, nextCompletedAt, id]
  );

  return queryOne(`SELECT * FROM todos WHERE id = ?`, [id]);
}

function deleteTodo(id) {
  const existing = queryOne(`SELECT id FROM todos WHERE id = ?`, [id]);
  if (!existing) return false;
  execute(`DELETE FROM todos WHERE id = ?`, [id]);
  return true;
}

function getMonthSummary(monthPrefix) {
  // monthPrefix: 'YYYY-MM'
  const rows = queryAll(
    `SELECT completed_date AS date, COUNT(*) AS count
     FROM todos
     WHERE completed = 1 AND completed_date LIKE ?
     GROUP BY completed_date
     ORDER BY completed_date ASC`,
    [`${monthPrefix}-%`]
  );
  const counts = {};
  let totalCompleted = 0;
  for (const r of rows) {
    counts[r.date] = Number(r.count);
    totalCompleted += Number(r.count);
  }
  return { counts, activeDays: rows.length, totalCompleted };
}

function getCompletedByDate(dateStr) {
  return queryAll(
    `SELECT * FROM todos WHERE completed = 1 AND completed_date = ? ORDER BY completed_at DESC, id DESC`,
    [dateStr]
  );
}

module.exports = {
  initDb,
  insertTodo,
  getTodosForToday,
  updateTodo,
  deleteTodo,
  getMonthSummary,
  getCompletedByDate,
};
