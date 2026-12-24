import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function createDefaultDb(makeFreshUser) {
  return {
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    users: [
      makeFreshUser({
        id: 'u_demo_male',
        name: 'Rohan',
        email: 'male@ember.demo',
        password: 'password123',
        age: 27,
        gender: 'man',
        city: 'Downtown',
        intent: 'Casual fun',
        bio: 'Always down for rooftop cocktails, late drives, and effortless banter.'
      }),
      makeFreshUser({
        id: 'u_demo_female',
        name: 'Priya',
        email: 'female@ember.demo',
        password: 'password123',
        age: 25,
        gender: 'woman',
        city: 'West End',
        intent: 'Casual fun',
        bio: 'Espresso mornings, spontaneous nights out, and great conversation.'
      })
    ],
    orders: {},
    upiPayments: [],
    verifications: [],
    reports: [],
    resetTokens: {}
  };
}

function normalizeDbSchema(loaded) {
  if (!loaded.sessionSecret) loaded.sessionSecret = crypto.randomBytes(32).toString('hex');
  if (!loaded.orders) loaded.orders = {};
  if (!Array.isArray(loaded.upiPayments)) loaded.upiPayments = [];
  if (!Array.isArray(loaded.verifications)) loaded.verifications = [];
  if (!Array.isArray(loaded.reports)) loaded.reports = [];
  if (!loaded.resetTokens) loaded.resetTokens = {};
  if (!Array.isArray(loaded.users)) loaded.users = [];
  for (const u of loaded.users) {
    if (!Array.isArray(u.interests)) u.interests = ['Coffee', 'Music', 'Travel'];
    if (!Array.isArray(u.photos)) u.photos = u.avatarUrl ? [u.avatarUrl] : [];
    if (typeof u.job !== 'string') u.job = 'Member';
    if (typeof u.boostUntil !== 'number') u.boostUntil = 0;
    if (typeof u.freeBoostsLeft !== 'number') u.freeBoostsLeft = 1;
    if (u.location === undefined) u.location = null;
    if (!u.passwordHash) u.passwordHash = hashPassword('password123');
  }
  return loaded;
}

export function createStorage({ dataDir, driver = 'sqlite', makeFreshUser }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const jsonPath = path.join(dataDir, 'db.json');
  const sqlitePath = path.join(dataDir, 'ember.sqlite');

  if (driver === 'json') {
    const load = () => {
      let parsed = null;
      if (fs.existsSync(jsonPath)) {
        try { parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch { parsed = null; }
      }
      const db = normalizeDbSchema(parsed || createDefaultDb(makeFreshUser));
      save(db);
      return db;
    };
    const save = (database) => {
      const payload = JSON.stringify(database, null, 2);
      const tmp = `${jsonPath}.tmp`;
      try {
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, jsonPath);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
          fs.writeFileSync(jsonPath, payload, 'utf8');
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        } else {
          throw err;
        }
      }
    };
    return { driver: 'json', load, save, close: () => {}, ping: () => true };
  }

  // Real ACID SQLite backend (built-in node:sqlite, WAL mode)
  const conn = new DatabaseSync(sqlitePath);
  conn.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS kv_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      gender TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      ts INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);

  const upsertMeta = conn.prepare('INSERT INTO kv_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const getMeta = conn.prepare('SELECT value FROM kv_meta WHERE key = ?');
  const upsertUser = conn.prepare('INSERT INTO users(id, email, gender, data, updated_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET email=excluded.email, gender=excluded.gender, data=excluded.data, updated_at=excluded.updated_at');
  const upsertReport = conn.prepare('INSERT INTO reports(id, status, ts, data) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, ts=excluded.ts, data=excluded.data');

  const save = (database) => {
    const now = Date.now();
    conn.exec('BEGIN IMMEDIATE');
    try {
      upsertMeta.run('sessionSecret', database.sessionSecret);
      upsertMeta.run('orders', JSON.stringify(database.orders || {}));
      upsertMeta.run('upiPayments', JSON.stringify(database.upiPayments || []));
      upsertMeta.run('verifications', JSON.stringify(database.verifications || []));
      upsertMeta.run('resetTokens', JSON.stringify(database.resetTokens || {}));

      // Sync users cleanly
      const keepUserIds = new Set((database.users || []).map((u) => u.id));
      for (const row of conn.prepare('SELECT id FROM users').all()) {
        if (!keepUserIds.has(row.id)) conn.prepare('DELETE FROM users WHERE id = ?').run(row.id);
      }
      for (const u of database.users || []) {
        upsertUser.run(u.id, u.email, u.gender, JSON.stringify(u), now);
      }

      // Sync reports cleanly
      const keepRepIds = new Set((database.reports || []).map((r) => r.id));
      for (const row of conn.prepare('SELECT id FROM reports').all()) {
        if (!keepRepIds.has(row.id)) conn.prepare('DELETE FROM reports WHERE id = ?').run(row.id);
      }
      for (const r of database.reports || []) {
        upsertReport.run(r.id, r.status, r.ts || now, JSON.stringify(r));
      }
      conn.exec('COMMIT');
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    }
  };

  const load = () => {
    const countRow = conn.prepare('SELECT COUNT(*) AS c FROM users').get();
    if (countRow && countRow.c > 0) {
      const secretRow = getMeta.get('sessionSecret');
      const ordersRow = getMeta.get('orders');
      const upiRow = getMeta.get('upiPayments');
      const verifRow = getMeta.get('verifications');
      const resetRow = getMeta.get('resetTokens');
      const users = conn.prepare('SELECT data FROM users').all().map((r) => JSON.parse(r.data));
      const reports = conn.prepare('SELECT data FROM reports ORDER BY ts DESC').all().map((r) => JSON.parse(r.data));
      return normalizeDbSchema({
        sessionSecret: secretRow ? secretRow.value : '',
        orders: ordersRow ? JSON.parse(ordersRow.value) : {},
        upiPayments: upiRow ? JSON.parse(upiRow.value) : [],
        verifications: verifRow ? JSON.parse(verifRow.value) : [],
        resetTokens: resetRow ? JSON.parse(resetRow.value) : {},
        users,
        reports
      });
    }

    // One-time migration from legacy db.json if present
    let initial = null;
    if (fs.existsSync(jsonPath)) {
      try { initial = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch { initial = null; }
    }
    const db = normalizeDbSchema(initial || createDefaultDb(makeFreshUser));
    save(db);
    return db;
  };

  const ping = () => {
    const r = conn.prepare('SELECT 1 AS ok').get();
    return Boolean(r && r.ok === 1);
  };

  return { driver: 'sqlite', path: sqlitePath, load, save, close: () => conn.close(), ping };
}
