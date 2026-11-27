const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'messages.json');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 16 * 1024;
const MAX_MESSAGES = 1000;
const MAX_PLAYERS = 24;
const WORLD = { width: 1000, height: 600 };
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon'
};
const obstacles = [
  { x: 250, y: 155, w: 82, h: 62 }, { x: 668, y: 155, w: 82, h: 62 },
  { x: 250, y: 383, w: 82, h: 62 }, { x: 668, y: 383, w: 82, h: 62 },
  { x: 455, y: 245, w: 90, h: 110 }
];
const colors = ['#9b83ff', '#59d4dd', '#ff718d', '#f2b85b', '#6bd79c', '#ff8e5c', '#63a9ff', '#e58bdb'];
const players = new Map();
let bullets = [];
let roundStartedAt = null;
let writeQueue = Promise.resolve();

async function readMessages() {
  try {
    const content = await fs.readFile(DB_FILE, 'utf8');
    const messages = JSON.parse(content);
    return Array.isArray(messages) ? messages : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function updateMessages(update) {
  const operation = writeQueue.then(async () => {
    const messages = await readMessages();
    const updated = await update(messages);
    const temporaryFile = `${DB_FILE}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryFile, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temporaryFile, DB_FILE);
    return updated;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

function sendJson(response, status, data) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN'
  });
  response.end(JSON.stringify(data));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = Buffer.alloc(0);
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      if (body.length + chunk.length > MAX_BODY) {
        settled = true;
        reject(Object.assign(new Error('Demande trop volumineuse.'), { status: 413 }));
        request.resume();
        return;
      }
      body = Buffer.concat([body, chunk]);
    });
    request.on('end', () => {
      if (settled) return;
      try {
        resolve(JSON.parse(body.toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Format JSON invalide.'), { status: 400 }));
      }
    });
    request.on('aborted', () => {
      if (!settled) reject(Object.assign(new Error('Demande interrompue.'), { status: 400 }));
    });
    request.on('error', (error) => {
      if (!settled) reject(error);
    });
  });
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, maxLength) : '';
}

function isAdmin(request) {
  const expected = process.env.ADMIN_TOKEN;
  const supplied = request.headers.authorization || '';
  if (!expected || !supplied.startsWith('Bearer ')) return false;
  const actualBuffer = Buffer.from(supplied.slice(7));
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

function publicPlayer(player) {
  return { id: player.id, name: player.name, x: Math.round(player.x * 10) / 10, y: Math.round(player.y * 10) / 10, angle: player.angle, score: player.score, deaths: player.deaths, health: Math.ceil(player.health), color: player.color, invulnerable: Date.now() < player.invulnerableUntil };
}

function getZone(now = Date.now()) {
  const elapsed = roundStartedAt === null ? 0 : now - roundStartedAt;
  const delay = 15000;
  const shrinkDuration = 150000;
  const progress = Math.max(0, Math.min(1, (elapsed - delay) / shrinkDuration));
  return {
    x: WORLD.width / 2,
    y: WORLD.height / 2,
    radius: 470 - progress * 370,
    closesIn: Math.max(0, Math.ceil((delay + shrinkDuration - elapsed) / 1000)),
    shrinking: elapsed > delay && progress < 1
  };
}

function spawnPoint() {
  const points = [{ x: 90, y: 90 }, { x: 910, y: 90 }, { x: 90, y: 510 }, { x: 910, y: 510 }, { x: 500, y: 90 }, { x: 500, y: 510 }];
  const point = points[Math.floor(Math.random() * points.length)];
  return { x: point.x + (Math.random() - .5) * 36, y: point.y + (Math.random() - .5) * 36 };
}

function circleHitsRect(x, y, radius, rect) {
  const nearestX = Math.max(rect.x, Math.min(x, rect.x + rect.w));
  const nearestY = Math.max(rect.y, Math.min(y, rect.y + rect.h));
  return (x - nearestX) ** 2 + (y - nearestY) ** 2 < radius ** 2;
}

function isBlocked(x, y, radius = 17) {
  return obstacles.some((rect) => circleHitsRect(x, y, radius, rect));
}

function movePlayer(player, dx, dy) {
  const nextX = Math.max(32, Math.min(WORLD.width - 32, player.x + dx));
  if (!isBlocked(nextX, player.y)) player.x = nextX;
  const nextY = Math.max(32, Math.min(WORLD.height - 32, player.y + dy));
  if (!isBlocked(player.x, nextY)) player.y = nextY;
}

function hitPlayer(bullet, target) {
  const owner = players.get(bullet.owner);
  if (!owner || target.id === bullet.owner || Date.now() < target.invulnerableUntil) return false;
  if (Math.hypot(bullet.x - target.x, bullet.y - target.y) > 21) return false;
  target.health = Math.max(0, target.health - 34);
  if (target.health === 0) {
    owner.score += 1;
    target.deaths += 1;
    const spawn = spawnPoint();
    target.x = spawn.x; target.y = spawn.y;
    target.health = 100;
    target.invulnerableUntil = Date.now() + 1200;
  }
  return true;
}

function updateGame() {
  const now = Date.now();
  const zone = getZone(now);
  for (const [id, player] of players) {
    if (now - player.lastSeen > 20000) { players.delete(id); continue; }
    const dt = Math.min((now - player.lastTick) / 1000, .05);
    player.lastTick = now;
    movePlayer(player, player.input.x * 220 * dt, player.input.y * 220 * dt);
    player.angle = player.input.angle;
    if (Math.hypot(player.x - zone.x, player.y - zone.y) > zone.radius) {
      player.health = Math.max(0, player.health - 12 * dt);
      if (player.health === 0) {
        player.deaths += 1;
        const spawn = spawnPoint();
        player.x = spawn.x; player.y = spawn.y;
        player.health = 100;
        player.invulnerableUntil = now + 1200;
      }
    }
    if (player.input.fire && now - player.lastShot >= 240) {
      player.lastShot = now;
      const speed = 540;
      bullets.push({ id: crypto.randomUUID(), owner: id, x: player.x + Math.cos(player.angle) * 23, y: player.y + Math.sin(player.angle) * 23, vx: Math.cos(player.angle) * speed, vy: Math.sin(player.angle) * speed, created: now, color: player.color });
    }
  }
  if (players.size === 0) roundStartedAt = null;
  const dt = 1 / 20;
  bullets = bullets.filter((bullet) => {
    bullet.x += bullet.vx * dt; bullet.y += bullet.vy * dt;
    if (now - bullet.created > 1400 || bullet.x < 0 || bullet.x > WORLD.width || bullet.y < 0 || bullet.y > WORLD.height || obstacles.some((rect) => circleHitsRect(bullet.x, bullet.y, 4, rect))) return false;
    for (const target of players.values()) if (hitPlayer(bullet, target)) return false;
    return true;
  });
}

async function serveStatic(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    return response.end();
  }
  let requestedPath;
  try { requestedPath = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); }
  catch { return sendJson(response, 400, { error: 'Adresse invalide.' }); }
  const filePath = path.resolve(ROOT, `.${requestedPath}`);
  if (!filePath.startsWith(`${ROOT}${path.sep}`)) return sendJson(response, 403, { error: 'Accès refusé.' });
  if (!new Set(['index.html', 'styles.css', 'script.js']).has(path.basename(filePath))) return sendJson(response, 404, { error: 'Page introuvable.' });
  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    sendJson(response, error.code === 'ENOENT' ? 404 : 500, { error: 'Page introuvable.' });
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/health' && request.method === 'GET') {
      return sendJson(response, 200, { ok: true, players: players.size, maxPlayers: MAX_PLAYERS, uptime: Math.floor(process.uptime()) });
    }
    if (url.pathname === '/api/game/join' && request.method === 'POST') {
      const data = await readJsonBody(request);
      if (players.size >= MAX_PLAYERS) return sendJson(response, 503, { error: 'L’arène est pleine. Réessaie un peu plus tard.' });
      const name = cleanText(data.name, 18) || 'Joueur';
      if (players.size === 0) roundStartedAt = Date.now();
      const spawn = spawnPoint();
      const id = crypto.randomUUID();
      const player = { id, name, x: spawn.x, y: spawn.y, angle: 0, score: 0, deaths: 0, health: 100, color: colors[Math.floor(Math.random() * colors.length)], input: { x: 0, y: 0, angle: 0, fire: false }, lastSeen: Date.now(), lastTick: Date.now(), lastShot: 0, invulnerableUntil: Date.now() + 1800 };
      players.set(id, player);
      return sendJson(response, 201, { playerId: id, player: publicPlayer(player), maxPlayers: MAX_PLAYERS });
    }
    if (url.pathname === '/api/game/input' && request.method === 'POST') {
      const data = await readJsonBody(request);
      const player = players.get(typeof data.playerId === 'string' ? data.playerId : '');
      if (!player) return sendJson(response, 404, { error: 'Joueur introuvable dans la partie.' });
      const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
      let x = Math.max(-1, Math.min(1, finite(data.x)));
      let y = Math.max(-1, Math.min(1, finite(data.y)));
      const length = Math.hypot(x, y);
      if (length > 1) { x /= length; y /= length; }
      player.input = { x, y, angle: finite(data.angle, player.angle), fire: data.fire === true };
      player.lastSeen = Date.now();
      return sendJson(response, 200, { ok: true });
    }
    if (url.pathname === '/api/game/state' && request.method === 'GET') {
      const id = url.searchParams.get('playerId') || '';
      const player = players.get(id);
      if (!player) return sendJson(response, 404, { error: 'Joueur introuvable dans la partie.' });
      player.lastSeen = Date.now();
      return sendJson(response, 200, { players: [...players.values()].map(publicPlayer), bullets: bullets.map((bullet) => ({ x: Math.round(bullet.x), y: Math.round(bullet.y), color: bullet.color })), zone: getZone() });
    }
    if (url.pathname === '/api/game/leave' && request.method === 'POST') {
      const data = await readJsonBody(request);
      if (typeof data.playerId === 'string') players.delete(data.playerId);
      bullets = bullets.filter((bullet) => bullet.owner !== data.playerId);
      return sendJson(response, 200, { ok: true });
    }
    if (url.pathname === '/api/contact' && request.method === 'POST') {
      const data = await readJsonBody(request);
      const name = cleanText(data.name, 100);
      const business = cleanText(data.business, 120);
      const email = cleanText(data.email, 254);
      const project = cleanText(data.project, 80);
      const message = cleanText(data.message, 5000);
      const validProjects = ['Site vitrine', 'Site pour commerce', 'Site éducatif', 'Refonte de site', 'Autre projet'];
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validProjects.includes(project) || !message) return sendJson(response, 400, { error: 'Vérifiez les champs obligatoires du formulaire.' });
      const savedMessage = { id: crypto.randomUUID(), submittedAt: new Date().toISOString(), name, business, email, project, message };
      await updateMessages((messages) => [...messages, savedMessage].slice(-MAX_MESSAGES));
      return sendJson(response, 201, { ok: true, message: 'Votre demande a bien été reçue.' });
    }
    if (url.pathname === '/api/messages' && request.method === 'GET') {
      if (!process.env.ADMIN_TOKEN) return sendJson(response, 503, { error: 'Accès administrateur non configuré.' });
      if (!isAdmin(request)) return sendJson(response, 401, { error: 'Authentification requise.' });
      return sendJson(response, 200, await readMessages());
    }
    const deleteMatch = url.pathname.match(/^\/api\/messages\/([\w-]+)$/);
    if (deleteMatch && request.method === 'DELETE') {
      if (!process.env.ADMIN_TOKEN) return sendJson(response, 503, { error: 'Accès administrateur non configuré.' });
      if (!isAdmin(request)) return sendJson(response, 401, { error: 'Authentification requise.' });
      let deleted = false;
      await updateMessages((messages) => messages.filter((item) => { if (item.id === deleteMatch[1]) { deleted = true; return false; } return true; }));
      return sendJson(response, deleted ? 200 : 404, deleted ? { ok: true } : { error: 'Demande introuvable.' });
    }
    if (url.pathname.startsWith('/api/')) return sendJson(response, 404, { error: 'Route API introuvable.' });
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    if (!response.headersSent) {
      sendJson(response, error.status || 500, { error: error.status ? error.message : 'Une erreur serveur est survenue.' });
    } else if (!response.destroyed) {
      response.destroy();
    }
  }
});

const gameLoop = setInterval(updateGame, 50);
server.on('error', (error) => {
  console.error('Impossible de démarrer le serveur.', error.message);
  clearInterval(gameLoop);
  process.exitCode = 1;
});
fs.mkdir(DATA_DIR, { recursive: true })
  .then(() => server.listen(PORT, '0.0.0.0', () => console.log(`Serveur prêt sur le port ${PORT}`)))
  .catch((error) => {
    console.error('Impossible de préparer le stockage des demandes.', error.message);
    clearInterval(gameLoop);
    process.exitCode = 1;
  });
