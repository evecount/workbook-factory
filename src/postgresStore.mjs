import pg from 'pg';
import { createSqlStore } from './sqlStore.mjs';

export async function createPostgresStore(databaseUrl) {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    ssl: databaseUrl.includes('sslmode=disable') ? false : { rejectUnauthorized: true },
  });
  const query = async (sql, params = []) => {
    const result = await pool.query(sql, params);
    return result.rows;
  };
  const store = createSqlStore({ query, dialect: 'postgres' });
  store.close = () => pool.end();
  return store;
}
