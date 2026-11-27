const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'portal.json');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_FILE = 1024 * 1024;
const SESSION_TTL = 8 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ACCESS_CODE = process.env.SITE_ACCESS_CODE || '';
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const ALLOWED_TYPES = new Set(['cours', 'colles', 'concours', 'reunions', 'suivi', 'communication', 'administratif']);
const ALLOWED_FILES = new Set(['index.html', 'styles.css', 'script.js', 'assets/uqtr.svg', 'assets/sigma.svg']);
const attempts = new Map();
let writeQueue = Promise.resolve();

function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}
function cookieOptions(maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `portal_session=${maxAge ? sessionToken() : ''}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}
function sessionToken() {
  const expires = Date.now() + SESSION_TTL;
  const nonce = crypto.randomBytes(24).toString('hex');
  const payload = `${expires}.${nonce}`;
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${signature}`;
}
function getUser(request) {
  if (!SESSION_SECRET) return null;
  const cookies = Object.fromEntries((request.headers.cookie || '').split(';').map((part) => part.trim().split(/=(.*)/s).slice(0, 2)));
  const token = cookies.portal_session || '';
  const pieces = token.split('.');
  if (pieces.length !== 3 || !/^\d+$/.test(pieces[0]) || Number(pieces[0]) < Date.now()) return null;
  const payload = `${pieces[0]}.${pieces[1]}`;
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  if (!safeEqual(signature, pieces[2])) return null;
  try { return JSON.parse(Buffer.from(pieces[1], 'hex').toString('utf8')); } catch { return null; }
}
// Token payload is opaque random data; user details are kept server-side in the signed token via a nonce lookup.
const sessions = new Map();
function makeSession(user) {
  const expires = Date.now() + SESSION_TTL;
  const nonce = crypto.randomBytes(24).toString('hex');
  sessions.set(nonce, { user, expires });
  const payload = `${expires}.${nonce}`;
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${signature}`;
}
function authenticatedUser(request) {
  if (!SESSION_SECRET) return null;
  const cookies = Object.fromEntries((request.headers.cookie || '').split(';').map((part) => part.trim().split(/=(.*)/s).slice(0, 2)));
  const pieces = (cookies.portal_session || '').split('.');
  if (pieces.length !== 3 || !/^\d+$/.test(pieces[0]) || Number(pieces[0]) < Date.now()) return null;
  const payload = `${pieces[0]}.${pieces[1]}`;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  if (!safeEqual(expected, pieces[2])) return null;
  const session = sessions.get(pieces[1]);
  if (!session || session.expires < Date.now()) { sessions.delete(pieces[1]); return null; }
  return session.user;
}
function clearSession(request) {
  const cookies = Object.fromEntries((request.headers.cookie || '').split(';').map((part) => part.trim().split(/=(.*)/s).slice(0, 2)));
  const pieces = (cookies.portal_session || '').split('.');
  if (pieces.length === 3) sessions.delete(pieces[1]);
}
function sendJson(response, status, value, extraHeaders = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders });
  response.end(JSON.stringify(value));
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    request.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) { reject(Object.assign(new Error('Demande trop volumineuse.'), { status: 413 })); request.destroy(); } else chunks.push(chunk); });
    request.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('Format JSON invalide.'), { status: 400 })); } });
    request.on('error', reject);
  });
}
function clean(value, max) { return typeof value === 'string' ? value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, max) : ''; }
async function readStore() {
  try { const parsed = JSON.parse(await fs.readFile(STORE_FILE, 'utf8')); return Array.isArray(parsed.items) ? parsed : { items: [] }; }
  catch (error) { if (error.code === 'ENOENT') return { items: [] }; throw error; }
}
function saveStore(store) {
  const operation = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const temp = `${STORE_FILE}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temp, STORE_FILE);
  });
  writeQueue = operation.catch(() => {});
  return operation;
}
function rateLimited(ip) {
  const now = Date.now(); const entry = attempts.get(ip);
  if (!entry || now - entry.started > 15 * 60 * 1000) { attempts.set(ip, { started: now, count: 1 }); return false; }
  entry.count += 1; return entry.count > 10;
}
function headers() { return { 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" }; }
async function serveStatic(request, response, pathname) {
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return sendJson(response, 400, { error: 'Adresse invalide.' }); }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!ALLOWED_FILES.has(relative)) return sendJson(response, 404, { error: 'Page introuvable.' });
  try { const content = await fs.readFile(path.join(ROOT, relative)); response.writeHead(200, { ...headers(), 'Content-Type': MIME[path.extname(relative)] || 'application/octet-stream' }); response.end(request.method === 'HEAD' ? undefined : content); }
  catch { sendJson(response, 404, { error: 'Page introuvable.' }); }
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
        const token = makeSession({ firstName, lastName });
        const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
        return sendJson(response, 200, { ok: true }, { 'Set-Cookie': `portal_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}${secure}` });
      }
      if (url.pathname === '/api/logout' && request.method === 'POST') { clearSession(request); const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''; return sendJson(response, 200, { ok: true }, { 'Set-Cookie': `portal_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` }); }
      if (url.pathname === '/api/me' && request.method === 'GET') {
        const user = authenticatedUser(request); if (!user) return sendJson(response, 401, { error: 'Connexion requise.' });
        const store = await readStore(); return sendJson(response, 200, { user, items: store.items.map(({ file, ...item }) => ({ ...item, file: file ? { name: file.name, type: file.type } : null })) });
      }
      if (url.pathname === '/api/items' && request.method === 'POST') {
        const user = authenticatedUser(request); if (!user) return sendJson(response, 401, { error: 'Connexion requise.' });
        const body = await readBody(request); const type = clean(body.type, 30); const title = clean(body.title, 120); const description = clean(body.description, 4000); const date = clean(body.date, 10);
        if (!ALLOWED_TYPES.has(type) || !title) return sendJson(response, 400, { error: 'Choisissez un espace et un titre valides.' });
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return sendJson(response, 400, { error: 'La date n’est pas valide.' });
        let file = null;
        if (body.file) {
          const name = clean(body.file.name, 150); const mime = clean(body.file.type, 100); const encoded = typeof body.file.data === 'string' ? body.file.data : '';
          if (!name || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || Buffer.byteLength(encoded, 'base64') > MAX_FILE) return sendJson(response, 400, { error: 'Fichier invalide ou supérieur à 1 Mo.' });
          file = { name, type: mime || 'application/octet-stream', data: encoded };
        }
        const store = await readStore(); const item = { id: crypto.randomUUID(), type, title, description, date, author: `${user.firstName} ${user.lastName}`, createdAt: new Date().toISOString(), file };
        store.items.unshift(item); store.items = store.items.slice(0, 500); await saveStore(store);
        const { file: savedFile, ...publicItem } = item; return sendJson(response, 201, { ...publicItem, file: savedFile ? { name: savedFile.name, type: savedFile.type } : null });
      }
      const fileMatch = url.pathname.match(/^\/api\/files\/([\w-]+)$/);
      if (fileMatch && request.method === 'GET') {
        if (!authenticatedUser(request)) return sendJson(response, 401, { error: 'Connexion requise.' });
        const store = await readStore(); const item = store.items.find((entry) => entry.id === fileMatch[1]);
        if (!item || !item.file) return sendJson(response, 404, { error: 'Fichier introuvable.' });
        const bytes = Buffer.from(item.file.data, 'base64');
        response.writeHead(200, { ...headers(), 'Content-Type': item.file.type, 'Content-Length': bytes.length, 'Content-Disposition': `attachment; filename="${item.file.name.replace(/["\\\r\n]/g, '_')}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }); response.end(bytes); return;
      }
      return sendJson(response, 404, { error: 'Route introuvable.' });
    }
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }); return response.end(); }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : 'Une erreur serveur est survenue.' }); else response.destroy();
  }
});
server.headersTimeout = 10000; server.requestTimeout = 20000;
if (SESSION_SECRET.length < 32 && SESSION_SECRET) console.warn('SESSION_SECRET devrait contenir au moins 32 caractères aléatoires.');
fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 }).then(() => server.listen(PORT, '0.0.0.0', () => console.log(`Portail prêt sur le port ${PORT}`))).catch((error) => { console.error('Démarrage impossible :', error.message); process.exitCode = 1; });
