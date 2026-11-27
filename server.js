const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

const ROOT = __dirname;
const LEGACY_STORE_FILE = path.join(ROOT, 'data', 'portal.json');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_FILE = 1024 * 1024;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ACCESS_CODE = process.env.SITE_ACCESS_CODE || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const ALLOWED_TYPES = new Set(['cours', 'colles', 'concours', 'reunions', 'suivi', 'communication', 'administratif']);
const ALLOWED_FILES = new Set(['index.html', 'styles.css', 'script.js', 'assets/uqtr.svg', 'assets/sigma.svg']);
const attempts = new Map();
const sessions = new Map();
const pool = new Pool({ connectionString: DATABASE_URL, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });

function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}
function makeSession(user) {
  const expires = Date.now() + SESSION_TTL;
  const nonce = crypto.randomBytes(24).toString('hex');
  sessions.set(nonce, { user, expires });
  const payload = `${expires}.${nonce}`;
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${signature}`;
}
function cookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').map((part) => part.trim().split(/=(.*)/s).slice(0, 2)));
}
function authenticatedUser(request) {
  if (!SESSION_SECRET) return null;
  const pieces = (cookies(request).portal_session || '').split('.');
  if (pieces.length !== 3 || !/^\d+$/.test(pieces[0]) || Number(pieces[0]) < Date.now()) return null;
  const payload = `${pieces[0]}.${pieces[1]}`;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  if (!safeEqual(expected, pieces[2])) return null;
  const session = sessions.get(pieces[1]);
  if (!session || session.expires < Date.now()) { sessions.delete(pieces[1]); return null; }
  return session.user;
}
function clearSession(request) {
  const pieces = (cookies(request).portal_session || '').split('.');
  if (pieces.length === 3) sessions.delete(pieces[1]);
}
function sendJson(response, status, value, extraHeaders = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders });
  response.end(JSON.stringify(value));
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let finished = false;
    request.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > MAX_BODY) { finished = true; reject(Object.assign(new Error('Demande trop volumineuse.'), { status: 413 })); request.resume(); }
      else chunks.push(chunk);
    });
    request.on('end', () => {
      if (finished) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Format JSON invalide.'), { status: 400 })); }
    });
    request.on('error', (error) => { if (!finished) reject(error); });
  });
}
function clean(value, max) { return typeof value === 'string' ? value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, max) : ''; }
function rateLimited(ip) {
  const now = Date.now(); const entry = attempts.get(ip);
  if (!entry || now - entry.started > 15 * 60 * 1000) { attempts.set(ip, { started: now, count: 1 }); return false; }
  entry.count += 1; return entry.count > 10;
}
function securityHeaders() {
  return { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" };
}
function publicItem(row) {
  return { id: row.id, type: row.type, title: row.title, description: row.description, date: row.event_date || '', author: row.author, createdAt: new Date(row.created_at).toISOString(), file: row.file_name ? { name: row.file_name, type: row.file_type } : null };
}
async function readItems() {
  const result = await pool.query('SELECT id, type, title, description, event_date, author, created_at, file_name, file_type FROM portal_items ORDER BY created_at DESC LIMIT 500');
  return result.rows.map(publicItem);
}
async function initializeDatabase() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL est manquant. Configurez la connexion Render PostgreSQL.');
  await pool.query(`CREATE TABLE IF NOT EXISTS portal_items (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('cours','colles','concours','reunions','suivi','communication','administratif')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    event_date DATE,
    author TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    file_name TEXT,
    file_type TEXT,
    file_data BYTEA,
    CHECK ((file_name IS NULL AND file_type IS NULL AND file_data IS NULL) OR (file_name IS NOT NULL AND file_type IS NOT NULL AND file_data IS NOT NULL))
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS portal_items_type_created_idx ON portal_items (type, created_at DESC)');
  await migrateLegacyJson();
}
async function migrateLegacyJson() {
  let legacy;
  try { legacy = JSON.parse(await fs.readFile(LEGACY_STORE_FILE, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw new Error(`Impossible de lire l’ancien fichier de données : ${error.message}`); }
  if (!Array.isArray(legacy.items) || legacy.items.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const item of legacy.items.slice(0, 500)) {
      if (!item.id || !ALLOWED_TYPES.has(item.type) || !item.title) continue;
      const file = item.file && typeof item.file.data === 'string' ? item.file : null;
      await client.query(`INSERT INTO portal_items (id,type,title,description,event_date,author,created_at,file_name,file_type,file_data)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`, [
        String(item.id), item.type, clean(item.title, 120), clean(item.description, 4000), item.date || null,
        clean(item.author || 'Membre', 125), item.createdAt || new Date().toISOString(), file ? clean(file.name, 150) : null,
        file ? clean(file.type || 'application/octet-stream', 100) : null, file ? Buffer.from(file.data, 'base64') : null
      ]);
    }
    await client.query('COMMIT');
    console.log(`Migration de ${legacy.items.length} anciennes ressources terminée (les identifiants existants ne sont pas dupliqués).`);
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
async function serveStatic(request, response, pathname) {
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return sendJson(response, 400, { error: 'Adresse invalide.' }); }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!ALLOWED_FILES.has(relative)) return sendJson(response, 404, { error: 'Page introuvable.' });
  try {
    const content = await fs.readFile(path.join(ROOT, relative));
    response.writeHead(200, { ...securityHeaders(), 'Content-Type': MIME[path.extname(relative)] || 'application/octet-stream' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch { sendJson(response, 404, { error: 'Page introuvable.' }); }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      if (['POST', 'PUT', 'DELETE'].includes(request.method)) {
        const origin = request.headers.origin;
        if (origin && new URL(origin).host !== request.headers.host) return sendJson(response, 403, { error: 'Origine non autorisée.' });
      }
      if (url.pathname === '/api/login' && request.method === 'POST') {
        const ip = request.socket.remoteAddress || 'unknown';
        if (rateLimited(ip)) return sendJson(response, 429, { error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
        if (!ACCESS_CODE || !SESSION_SECRET) return sendJson(response, 503, { error: 'Le portail doit être configuré par son responsable avant l’ouverture des accès.' });
        const body = await readBody(request); const firstName = clean(body.firstName, 60); const lastName = clean(body.lastName, 60); const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!firstName || !lastName || !code || !safeEqual(code, ACCESS_CODE)) return sendJson(response, 401, { error: 'Informations incorrectes ou code d’accès invalide.' });
        const token = makeSession({ firstName, lastName }); const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
        return sendJson(response, 200, { ok: true }, { 'Set-Cookie': `portal_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}${secure}` });
      }
      if (url.pathname === '/api/logout' && request.method === 'POST') {
        clearSession(request); const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
        return sendJson(response, 200, { ok: true }, { 'Set-Cookie': `portal_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
      }
      if (url.pathname === '/api/me' && request.method === 'GET') {
        if (!authenticatedUser(request)) return sendJson(response, 401, { error: 'Connexion requise.' });
        return sendJson(response, 200, { user: authenticatedUser(request), items: await readItems() });
      }
      if (url.pathname === '/api/items' && request.method === 'POST') {
        const user = authenticatedUser(request); if (!user) return sendJson(response, 401, { error: 'Connexion requise.' });
        const body = await readBody(request); const type = clean(body.type, 30); const title = clean(body.title, 120); const description = clean(body.description, 4000); const date = clean(body.date, 10);
        if (!ALLOWED_TYPES.has(type) || !title) return sendJson(response, 400, { error: 'Choisissez un espace et un titre valides.' });
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return sendJson(response, 400, { error: 'La date n’est pas valide.' });
        let fileName = null; let fileType = null; let fileData = null;
        if (body.file) {
          fileName = clean(body.file.name, 150); fileType = clean(body.file.type, 100) || 'application/octet-stream';
          const encoded = typeof body.file.data === 'string' ? body.file.data : '';
          if (!fileName || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || Buffer.byteLength(encoded, 'base64') > MAX_FILE) return sendJson(response, 400, { error: 'Fichier invalide ou supérieur à 1 Mo.' });
          fileData = Buffer.from(encoded, 'base64');
        }
        const id = crypto.randomUUID(); const author = `${user.firstName} ${user.lastName}`;
        const inserted = await pool.query(`INSERT INTO portal_items (id,type,title,description,event_date,author,file_name,file_type,file_data)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,type,title,description,event_date,author,created_at,file_name,file_type`,
        [id, type, title, description, date || null, author, fileName, fileType, fileData]);
        return sendJson(response, 201, publicItem(inserted.rows[0]));
      }
      const fileMatch = url.pathname.match(/^\/api\/files\/([\w-]+)$/);
      if (fileMatch && request.method === 'GET') {
        if (!authenticatedUser(request)) return sendJson(response, 401, { error: 'Connexion requise.' });
        const result = await pool.query('SELECT file_name,file_type,file_data FROM portal_items WHERE id=$1 AND file_data IS NOT NULL', [fileMatch[1]]);
        if (!result.rowCount) return sendJson(response, 404, { error: 'Fichier introuvable.' });
        const file = result.rows[0]; const safeName = file.file_name.replace(/["\\\r\n]/g, '_');
        response.writeHead(200, { ...securityHeaders(), 'Content-Type': file.file_type, 'Content-Length': file.file_data.length, 'Content-Disposition': `attachment; filename="${safeName}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
        response.end(file.file_data); return;
      }
      return sendJson(response, 404, { error: 'Route introuvable.' });
    }
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }); return response.end(); }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error('Erreur serveur :', error.message);
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : 'Une erreur serveur est survenue.' }); else response.destroy();
  }
});
server.headersTimeout = 10000; server.requestTimeout = 20000;
pool.on('error', (error) => console.error('Erreur PostgreSQL :', error.message));
async function start() {
  if (SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET doit contenir au moins 32 caractères aléatoires.');
  if (!ACCESS_CODE) throw new Error('SITE_ACCESS_CODE est manquant.');
  await initializeDatabase();
  server.listen(PORT, '0.0.0.0', () => console.log(`Portail prêt sur le port ${PORT} — PostgreSQL connecté.`));
}
start().catch(async (error) => { console.error('Démarrage impossible :', error.message); await pool.end(); process.exitCode = 1; });
