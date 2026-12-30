import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqlStore } from './sqlStore.mjs';

export function createSqliteStore(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  const query = async (sql, params = []) => {
    const stmt = db.prepare(sql);
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith('SELECT')) return stmt.all(...params);
    stmt.run(...params);
    return [];
  };
  const store = createSqlStore({ query, dialect: 'sqlite' });
  store.close = () => db.close();
  return store;
}
