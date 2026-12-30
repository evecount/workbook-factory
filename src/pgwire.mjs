// Minimal Postgres client over the wire protocol. Zero npm dependencies.
// Supports SSL, password, MD5 and SCRAM-SHA-256, plus parameterized queries.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

function md5(text) {
  return createHash('md5').update(text).digest('hex');
}

function xor(a, b) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] ^ b[i];
  return out;
}

function scramProof(password, salt, iterations, authMessage) {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const clientSig = createHmac('sha256', storedKey).update(authMessage).digest();
  return xor(clientKey, clientSig).toString('base64');
}

function parseScram(payload) {
  const out = {};
  for (const part of String(payload).split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

export function parseDatabaseUrl(url) {
  const parsed = new URL(url);
  const sslmode = parsed.searchParams.get('sslmode') || '';
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 5432),
    user: decodeURIComponent(parsed.username || ''),
    password: decodeURIComponent(parsed.password || ''),
    database: decodeURIComponent((parsed.pathname || '/').slice(1) || parsed.username || ''),
    ssl: sslmode !== 'disable',
  };
}

class PgConnection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.flush();
    });
    socket.on('error', (err) => this.fail(err));
    socket.on('close', () => this.fail(new Error('Postgres connection closed')));
  }

  fail(err) {
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter.reject(err);
  }

  flush() {
    while (this.waiters.length && this.buffer.length >= 5) {
      const len = this.buffer.readInt32BE(1);
      if (this.buffer.length < 1 + len) return;
      const type = String.fromCharCode(this.buffer[0]);
      const body = this.buffer.subarray(5, 1 + len);
      this.buffer = this.buffer.subarray(1 + len);
      this.waiters.shift().resolve({ type, body });
    }
  }

  read() {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.flush();
    });
  }

  write(type, body) {
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const msg = Buffer.alloc(5 + payload.length);
    msg[0] = type.charCodeAt(0);
    msg.writeInt32BE(4 + payload.length, 1);
    payload.copy(msg, 5);
    this.socket.write(msg);
  }

  writeStartup(params) {
    const parts = [Buffer.from([0, 3, 0, 0])];
    for (const [k, v] of Object.entries(params)) {
      parts.push(Buffer.from(`${k}\0${v}\0`));
    }
    parts.push(Buffer.from([0]));
    const body = Buffer.concat(parts);
    const msg = Buffer.alloc(4 + body.length);
    msg.writeInt32BE(4 + body.length, 0);
    body.copy(msg, 4);
    this.socket.write(msg);
  }
}

function connectSocket({ host, port, ssl }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port }, () => {
      if (!ssl) return resolve(socket);
      const req = Buffer.alloc(8);
      req.writeInt32BE(8, 0);
      req.writeInt32BE(80877103, 4);
      socket.write(req);
      socket.once('data', (chunk) => {
        if (chunk[0] !== 0x53) { // 'S'
          socket.destroy();
          reject(new Error('Postgres server refused SSL'));
          return;
        }
        const secure = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(secure));
        secure.on('error', reject);
      });
    });
    socket.on('error', reject);
  });
}

async function authenticate(conn, { user, password, database }) {
  conn.writeStartup({ user, database, client_encoding: 'UTF8' });
  let scram = null;
  for (;;) {
    const msg = await conn.read();
    if (msg.type === 'R') {
      const code = msg.body.readInt32BE(0);
      if (code === 0) continue;
      if (code === 3) {
        conn.write('p', `${password}\0`);
        continue;
      }
      if (code === 5) {
        const salt = msg.body.subarray(4, 8);
        const inner = md5(password + user);
        conn.write('p', `md5${md5(Buffer.concat([Buffer.from(inner), salt]))}\0`);
        continue;
      }
      if (code === 10) {
        const nonce = randomBytes(18).toString('base64');
        const clientFirstBare = `n=,r=${nonce}`;
        const clientFirst = `n,,${clientFirstBare}`;
        const mech = Buffer.from('SCRAM-SHA-256\0');
        const data = Buffer.from(clientFirst);
        const body = Buffer.alloc(mech.length + 4 + data.length);
        mech.copy(body, 0);
        body.writeInt32BE(data.length, mech.length);
        data.copy(body, mech.length + 4);
        conn.write('p', body);
        scram = { nonce, clientFirstBare };
        continue;
      }
      if (code === 11 && scram) {
        const serverFirst = msg.body.subarray(4).toString();
        const parsed = parseScram(serverFirst);
        if (!parsed.r?.startsWith(scram.nonce)) throw new Error('Postgres SCRAM nonce mismatch');
        const clientFinalBare = `c=biws,r=${parsed.r}`;
        const authMessage = `${scram.clientFirstBare},${serverFirst},${clientFinalBare}`;
        const proof = scramProof(password, Buffer.from(parsed.s, 'base64'), Number(parsed.i), authMessage);
        scram.serverSignature = createHmac('sha256',
          createHash('sha256').update(
            createHmac('sha256', pbkdf2Sync(password, Buffer.from(parsed.s, 'base64'), Number(parsed.i), 32, 'sha256'))
              .update('Server Key').digest(),
          ).digest(),
        ).update(authMessage).digest('base64');
        conn.write('p', `${clientFinalBare},p=${proof}`);
        continue;
      }
      if (code === 12) continue;
      throw new Error(`Unsupported Postgres auth method ${code}`);
    }
    if (msg.type === 'E') throw new Error(msg.body.toString().split('\0').filter(Boolean).join(' '));
    if (msg.type === 'Z') return;
  }
}

function parseRowDescription(body) {
  const count = body.readInt16BE(0);
  const cols = [];
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    const end = body.indexOf(0, offset);
    cols.push(body.subarray(offset, end).toString());
    offset = end + 1 + 18;
  }
  return cols;
}

function parseDataRow(body, cols) {
  const count = body.readInt16BE(0);
  const row = {};
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    const len = body.readInt32BE(offset);
    offset += 4;
    if (len === -1) row[cols[i]] = null;
    else {
      row[cols[i]] = body.subarray(offset, offset + len).toString();
      offset += len;
    }
  }
  return row;
}

export async function connectPostgres(url) {
  const cfg = parseDatabaseUrl(url);
  const socket = await connectSocket(cfg);
  const conn = new PgConnection(socket);
  await authenticate(conn, cfg);

  async function query(sql, params = []) {
    conn.write('P', Buffer.concat([Buffer.from(`\0${sql}\0`), Buffer.from([0, 0])]));
    const formats = Buffer.alloc(2); // all text
    const count = Buffer.alloc(2);
    count.writeInt16BE(params.length, 0);
    const values = [Buffer.from('\0\0'), formats, count];
    for (const value of params) {
      const head = Buffer.alloc(4);
      if (value == null) {
        head.writeInt32BE(-1, 0);
        values.push(head);
      } else {
        const buf = Buffer.from(String(value));
        head.writeInt32BE(buf.length, 0);
        values.push(head, buf);
      }
    }
    values.push(Buffer.alloc(2)); // all text results
    conn.write('B', Buffer.concat(values));
    conn.write('D', Buffer.from('P\0'));
    conn.write('E', Buffer.concat([Buffer.from('\0'), Buffer.from([0, 0, 0, 0])]));
    conn.write('S', Buffer.alloc(0));

    const rows = [];
    let cols = [];
    for (;;) {
      const msg = await conn.read();
      if (msg.type === '1' || msg.type === '2' || msg.type === 'n' || msg.type === 'N') continue;
      if (msg.type === 'T') { cols = parseRowDescription(msg.body); continue; }
      if (msg.type === 'D') { rows.push(parseDataRow(msg.body, cols)); continue; }
      if (msg.type === 'C' || msg.type === 'I') continue;
      if (msg.type === 'E') throw new Error(msg.body.toString().split('\0').filter(Boolean).join(' '));
      if (msg.type === 'Z') return rows;
    }
  }

  return {
    query,
    async close() {
      try { conn.write('X', Buffer.alloc(0)); } catch { /* ignore */ }
      socket.end();
    },
  };
}

export async function withPostgres(url, fn) {
  const client = await connectPostgres(url);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}
