// =============================================================
// Catering menu API (Cloudflare Worker)
//   GET  /api/menu          public  - the menu JSON (hidden things removed)
//   GET  /api/img/<id>      public  - a menu photo
//   POST /api/login         owner password -> session cookie
//   POST /api/logout
//   GET  /api/session       is the cookie valid?
//   GET  /api/admin/menu    owner only - the FULL menu (including hidden things)
//   PUT  /api/admin/menu    owner only - save the menu
//   POST /api/admin/upload  owner only - upload a photo (JPEG)
//
// Secrets (never put these in code): ADMIN_PASSWORD, SESSION_SECRET
// Storage: one KV namespace bound as MENU (see wrangler.jsonc)
// =============================================================

const enc = new TextEncoder();

const DEFAULT_MENU = {
  siteName: 'My Catering',
  tagline: 'Home-cooked food for every occasion',
  about: '',
  currency: 'R',
  phone: '',
  whatsapp: '',
  email: '',
  orderNote: '',
  sections: [
    {
      name: 'Platters',
      note: 'Open the admin page to replace this with your own menu.',
      image: '',
      featured: false,
      hidden: false,
      items: [
        { name: 'Sample platter', price: 250, unit: 'serves 10', description: 'Edit or delete me.', soldOut: false, hidden: false },
      ],
    },
  ],
};

const MAX_PHOTO_BYTES = 600 * 1024;
const IMAGE_ID_PATTERN = /^[0-9a-f-]{36}$/;
const FAIL_LIMIT = 5;          // wrong passwords allowed...
const FAIL_WINDOW_SECONDS = 900; // ...per 15 minutes, per visitor

// ---------- Response helpers ----------

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function sessionCookie(value) {
  const maxAge = value ? 8 * 3600 : 0;
  return `session=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

// ---------- Crypto helpers ----------

function toBase64Url(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sign(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return toBase64Url(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// Compare without leaking timing information.
function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------- Input validation ----------
// Keep these limits in sync with LIMIT in admin/index.html.

const LIMITS = {
  siteName: 60, tagline: 120, about: 600, currency: 4, orderNote: 200,
  email: 120, phone: 30,
  name: 60, sectionNote: 200, unit: 40, description: 200,
  maxPrice: 1000000,
  sections: 40, itemsPerSection: 100,
  menuBytes: 512 * 1024, loginBytes: 2048, password: 256,
};

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Single-line text: strips control characters, collapses whitespace, enforces length.
function readText(value, label, max, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new InputError(`${label} must be text.`);
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (required && !text) throw new InputError(`${label} can't be empty.`);
  if (text.length > max) throw new InputError(`${label} is too long (max ${max} characters).`);
  return text;
}

// Multi-line text (keeps line breaks, for the "about" paragraph).
function readParagraph(value, label, max) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new InputError(`${label} must be text.`);
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (text.length > max) throw new InputError(`${label} is too long (max ${max} characters).`);
  return text;
}

// Prices are optional (blank = "ask me"). When present they must be a sensible number.
function readPrice(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InputError(`${label}: enter a price as a number, or leave it blank.`);
  }
  if (value < 0) throw new InputError(`${label}: price can't be negative.`);
  if (value > LIMITS.maxPrice) throw new InputError(`${label}: price can't be more than ${LIMITS.maxPrice}.`);
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) throw new InputError(`${label}: use at most 2 decimal places.`);
  return cents / 100;
}

function readBool(value, label, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new InputError(`${label} is not valid.`);
  return value;
}

function readImage(value, label) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !IMAGE_ID_PATTERN.test(value)) {
    throw new InputError(`${label}: photo reference is not valid. Re-upload the photo.`);
  }
  return value;
}

function readList(value, label, max) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new InputError(`${label} is not valid.`);
  if (value.length > max) throw new InputError(`Too many ${label} (max ${max}).`);
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new InputError(`${label} is not valid.`);
  }
  return value;
}

function readPhone(value) {
  const text = readText(value, 'Phone number', LIMITS.phone);
  if (text && !/^[+0-9 ()-]+$/.test(text)) throw new InputError('Phone number can only use digits, spaces, + ( ) and -.');
  return text;
}

// WhatsApp number: stored as digits only, with country code (e.g. 27821234567).
function readWhatsapp(value) {
  const text = readText(value, 'WhatsApp number', LIMITS.phone);
  if (!text) return '';
  const digits = text.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    throw new InputError('WhatsApp number must include the country code, e.g. 27821234567.');
  }
  return digits;
}

function readEmail(value) {
  const text = readText(value, 'Email', LIMITS.email);
  if (text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new InputError('That email address does not look right.');
  return text;
}

// Returns the cleaned menu, or throws an InputError that says exactly what is wrong.
function validateMenu(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new InputError('Menu data is not valid.');

  const seen = new Set();
  const sections = readList(data.sections, 'sections', LIMITS.sections).map((s, i) => {
    const name = readText(s.name, `Section #${i + 1} name`, LIMITS.name, true);
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (!/[a-z0-9]/.test(key)) throw new InputError(`Section "${name}" needs at least one letter or number.`);
    if (seen.has(key)) throw new InputError(`Two sections are called "${name}". Give each section its own name.`);
    seen.add(key);

    const items = readList(s.items, `items in "${name}"`, LIMITS.itemsPerSection).map((it, j) => {
      const itemName = readText(it.name, `${name}, item #${j + 1} name`, LIMITS.name, true);
      return {
        name: itemName,
        price: readPrice(it.price, `${name} → "${itemName}"`),
        unit: readText(it.unit, `${name} → "${itemName}" price note`, LIMITS.unit),
        description: readText(it.description, `${name} → "${itemName}" description`, LIMITS.description),
        soldOut: readBool(it.soldOut, `${name} → "${itemName}" sold-out flag`, false),
        hidden: readBool(it.hidden, `${name} → "${itemName}" hidden flag`, false),
      };
    });

    return {
      name,
      note: readText(s.note, `Section "${name}" note`, LIMITS.sectionNote),
      image: readImage(s.image, `Section "${name}"`),
      featured: readBool(s.featured, `Section "${name}" featured flag`, false),
      hidden: readBool(s.hidden, `Section "${name}" hidden flag`, false),
      items,
    };
  });

  return {
    siteName: readText(data.siteName, 'Business name', LIMITS.siteName, true),
    tagline: readText(data.tagline, 'Tagline', LIMITS.tagline),
    about: readParagraph(data.about, 'About text', LIMITS.about),
    currency: readText(data.currency, 'Currency symbol', LIMITS.currency),
    phone: readPhone(data.phone),
    whatsapp: readWhatsapp(data.whatsapp),
    email: readEmail(data.email),
    orderNote: readText(data.orderNote, 'Ordering note', LIMITS.orderNote),
    updated: new Date().toISOString(),
    sections,
  };
}

// Reads a JSON request body with a size cap and a content-type check.
async function readJsonBody(req, maxBytes) {
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new InputError('Expected JSON data.', 415);
  if (Number(req.headers.get('content-length')) > maxBytes) throw new InputError('That request is too large.', 413);

  const raw = await req.text();
  if (raw.length > maxBytes) throw new InputError('That request is too large.', 413);
  try { return JSON.parse(raw); } catch { throw new InputError('Bad data.'); }
}

// ---------- Login session ----------

async function isLoggedIn(req, env) {
  const match = (req.headers.get('cookie') || '').match(/(?:^|; )session=([^;]+)/);
  if (!match) return false;

  const [expires, signature] = match[1].split('.');
  if (!expires || !signature || !(Date.now() < +expires)) return false;

  return safeEqual(enc.encode(signature), enc.encode(await sign(env.SESSION_SECRET, expires)));
}

// ---------- Route handlers ----------

async function loadMenu(env) {
  const stored = await env.MENU.get('menu');
  if (!stored) return DEFAULT_MENU;
  try { return JSON.parse(stored); } catch { return DEFAULT_MENU; }
}

// Public view: hidden sections and hidden items never leave the server.
async function getPublicMenu(env) {
  const menu = await loadMenu(env);
  const sections = (menu.sections || [])
    .filter(s => !s.hidden)
    .map(s => ({ ...s, items: (s.items || []).filter(i => !i.hidden) }));
  return json({ ...menu, sections });
}

async function getAdminMenu(env) {
  return json(await loadMenu(env));
}

async function getImage(id, env) {
  const bytes = await env.MENU.get('img:' + id, 'arrayBuffer');
  if (!bytes) return new Response('Not found', { status: 404 });

  return new Response(bytes, {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'public, max-age=31536000, immutable', // ids never change
    },
  });
}

async function login(req, env) {
  const failKey = 'fail:' + (req.headers.get('cf-connecting-ip') || 'x');
  const failCount = +(await env.MENU.get(failKey)) || 0;
  if (failCount >= FAIL_LIMIT) return json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);

  const body = await readJsonBody(req, LIMITS.loginBytes);
  const password = body && body.password;
  if (typeof password !== 'string' || !password) throw new InputError('Enter your password.');
  if (password.length > LIMITS.password) throw new InputError('That password is too long.');

  const passwordOk = safeEqual(await sha256(password), await sha256(env.ADMIN_PASSWORD));

  if (!passwordOk) {
    await env.MENU.put(failKey, String(failCount + 1), { expirationTtl: FAIL_WINDOW_SECONDS });
    return json({ error: 'Wrong password' }, 401);
  }

  await env.MENU.delete(failKey);
  const expires = String(Date.now() + 8 * 3600e3);
  const cookieValue = expires + '.' + await sign(env.SESSION_SECRET, expires);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(cookieValue) });
}

function imageIds(menu) {
  return new Set((menu.sections || []).map(s => s.image).filter(Boolean));
}

async function saveMenu(req, env) {
  const data = await readJsonBody(req, LIMITS.menuBytes);
  const menu = validateMenu(data); // throws InputError with a clear message

  const before = imageIds(await loadMenu(env));
  await env.MENU.put('menu', JSON.stringify(menu));

  // Tidy up: delete photos that are no longer used by any section.
  const after = imageIds(menu);
  for (const id of before) {
    if (!after.has(id) && IMAGE_ID_PATTERN.test(id)) {
      try { await env.MENU.delete('img:' + id); } catch (err) { console.error(err); }
    }
  }
  return json({ ok: true });
}

async function uploadPhoto(req, env) {
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'image/jpeg') throw new InputError('Only JPEG photos can be uploaded.', 415);
  if (Number(req.headers.get('content-length')) > MAX_PHOTO_BYTES) {
    throw new InputError('Photo is too large (max 600 KB).', 413);
  }

  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new InputError('Photo is too large (max 600 KB).', 413);

  // A real JPEG starts with the bytes FF D8 FF; the header alone can be faked.
  const head = new Uint8Array(bytes.slice(0, 3));
  if (bytes.byteLength < 100 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
    throw new InputError('That file is not a valid JPEG photo.', 415);
  }

  const id = crypto.randomUUID();
  await env.MENU.put('img:' + id, bytes);
  return json({ id });
}

// ---------- Router ----------

export default {
  async fetch(req, env) {
    try {
      return await route(req, env);
    } catch (err) {
      if (err instanceof InputError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
};

async function route(req, env) {
  const path = new URL(req.url).pathname;
  const method = req.method;

  // Public routes (no login needed)
  if (path === '/api/menu' && method === 'GET') return getPublicMenu(env);

  const imageMatch = path.match(/^\/api\/img\/([0-9a-f-]{36})$/);
  if (imageMatch && method === 'GET') return getImage(imageMatch[1], env);

  // Everything below needs the secrets to be configured
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: 'Server not configured' }, 500);

  if (path === '/api/login' && method === 'POST') return login(req, env);
  if (path === '/api/logout' && method === 'POST') return json({ ok: true }, 200, { 'set-cookie': sessionCookie('') });

  if (path === '/api/session') {
    const ok = await isLoggedIn(req, env);
    return json({ ok }, ok ? 200 : 401);
  }

  // Owner-only routes
  if (path.startsWith('/api/admin/')) {
    if (!await isLoggedIn(req, env)) return json({ error: 'Please sign in again' }, 401);

    if (path === '/api/admin/menu' && method === 'GET') return getAdminMenu(env);
    if (path === '/api/admin/menu' && method === 'PUT') return saveMenu(req, env);
    if (path === '/api/admin/upload' && method === 'POST') return uploadPhoto(req, env);
  }

  return json({ error: 'Not found' }, 404);
}
