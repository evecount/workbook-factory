import { connectPostgres } from './pgwire.mjs';
import { createSqlStore } from './sqlStore.mjs';

export async function createPostgresStore(databaseUrl) {
  const client = await connectPostgres(databaseUrl);
  const query = (sql, params = []) => client.query(sql, params);
  const store = createSqlStore({ query, dialect: 'postgres' });
  store.close = () => client.close();
  return store;
}
