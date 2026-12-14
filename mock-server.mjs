/**
 * Zero-dependency local mock BYOE inference provider for testing Splicy end-to-end.
 * Implements:
 *   GET  /v1/runtimes
 *   GET  /v1/credits/balance
 *   POST /v1/quote
 *   POST /v1/events/ticket
 *   GET  /v1/events?ticket=...  (WebSocket push, RFC 6455)
 *   POST /v1/jobs
 *   GET  /v1/jobs               (supports ?ids=... batch sync)
 *   GET  /v1/jobs/:jobId
 *   GET  /v1/jobs/:jobId/file
 *   DELETE /v1/jobs/:jobId
 *
 * Run: node mock-server.mjs
 */
import crypto from 'node:crypto';
import http from 'node:http';

const PORT = Number(process.env.PORT || 8787);
const DEMO_KEY = process.env.MOCK_API_KEY || 'demo_live_splicy_12345';

let balanceMicro = 5_000_000; // $5.00
const jobs = new Map();
const tickets = new Map(); // ticket -> expiresAt
const sockets = new Set();

// Tiny valid 1x1 indigo PNG for mock image outputs
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
  'base64',
);

// Minimal valid ftyp+moov MP4 header stub for download/preview testing
const SAMPLE_MP4 = Buffer.from(
  '000000186674797069736f6d0000020069736f6d69736f326d7034310000000866726565',
  'hex',
);

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization',
  'access-control-max-age': '86400',
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    ...CORS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function requireAuth(req, res) {
  const auth = req.headers.authorization || '';
  if (auth !== `Bearer ${DEMO_KEY}`) {
    sendJson(res, 401, { error: 'unauthorized' });
    return false;
  }
  return true;
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function broadcastJobUpdate(eventName, job) {
  const frame = encodeWsTextFrame(
    JSON.stringify({
      type: 'job_update',
      event: eventName,
      job,
      serverTime: Date.now(),
    }),
  );
  for (const sock of sockets) {
    try {
      sock.write(frame);
    } catch {
      sockets.delete(sock);
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const { pathname } = url;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  if (req.method === 'GET' && pathname === '/v1/runtimes') {
    sendJson(res, 200, {
      runtimes: [
        { runtime: 'video-736p', modality: 'video', durations: [1, 3, 5, 7, 10] },
        { runtime: 'image-736p', modality: 'image' },
      ],
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/v1/credits/balance') {
    if (!requireAuth(req, res)) return;
    sendJson(res, 200, { balanceMicro });
    return;
  }

  if (req.method === 'POST' && pathname === '/v1/quote') {
    const body = await readJson(req).catch(() => ({}));
    const dur = Number(body?.spec?.duration || 5);
    const amountMicro = body?.modality === 'image' ? 30_000 : dur * 50_000;
    sendJson(res, 200, { quote: { amountMicro } });
    return;
  }

  if (req.method === 'POST' && pathname === '/v1/events/ticket') {
    if (!requireAuth(req, res)) return;
    const ticket = `ev1_${crypto.randomBytes(16).toString('hex')}`;
    const expiresAt = Date.now() + 30_000;
    tickets.set(ticket, expiresAt);
    sendJson(res, 200, { ticket, expiresAt });
    return;
  }

  if (req.method === 'POST' && pathname === '/v1/jobs') {
    if (!requireAuth(req, res)) return;
    const body = await readJson(req).catch(() => ({}));
    const modality = body?.modality === 'image' ? 'image' : 'video';
    const duration = modality === 'video' ? Number(body?.spec?.duration || 5) : null;
    const costMicro = modality === 'image' ? 30_000 : (duration || 5) * 50_000;
    balanceMicro = Math.max(0, balanceMicro - costMicro);

    const jobId = `job_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const job = {
      jobId,
      requestId: body.requestId || `req_${jobId}`,
      modality,
      mode: modality === 'video' ? body?.spec?.mode || 'fl2va' : null,
      prompt: String(body?.spec?.prompt || ''),
      duration,
      canvas: body?.spec?.canvas || [736, 1280],
      status: 'queued',
      progress: 0.1,
      outputUrl: null,
      createdAt: now,
      updatedAt: now,
    };
    jobs.set(jobId, job);
    sendJson(res, 202, { job });

    // Simulate async inference transitions pushed over WebSocket
    setTimeout(() => {
      const curr = jobs.get(jobId);
      if (!curr) return;
      curr.status = 'running';
      curr.progress = 0.55;
      curr.updatedAt = Date.now();
      broadcastJobUpdate('job.running', curr);
    }, 1200);

    setTimeout(() => {
      const curr = jobs.get(jobId);
      if (!curr) return;
      curr.status = 'completed';
      curr.progress = 1;
      curr.outputUrl = `/v1/jobs/${jobId}/file`;
      curr.updatedAt = Date.now();
      broadcastJobUpdate('job.completed', curr);
    }, 3200);
    return;
  }

  if (req.method === 'GET' && pathname === '/v1/jobs') {
    if (!requireAuth(req, res)) return;
    const idsParam = url.searchParams.get('ids');
    let list = Array.from(jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
    if (idsParam) {
      const wanted = new Set(idsParam.split(',').map((s) => s.trim()).filter(Boolean));
      list = list.filter((j) => wanted.has(j.jobId));
    }
    sendJson(res, 200, { jobs: list, serverTime: Date.now() });
    return;
  }

  const fileMatch = pathname.match(/^\/v1\/jobs\/([^/]+)\/file$/);
  if (req.method === 'GET' && fileMatch) {
    if (!requireAuth(req, res)) return;
    const job = jobs.get(decodeURIComponent(fileMatch[1]));
    if (!job) {
      sendJson(res, 404, { error: 'job_not_found' });
      return;
    }
    const isVideo = job.modality === 'video';
    res.writeHead(200, {
      ...CORS,
      'content-type': isVideo ? 'video/mp4' : 'image/png',
      'cache-control': 'no-store',
    });
    res.end(isVideo ? SAMPLE_MP4 : SAMPLE_PNG);
    return;
  }

  const singleMatch = pathname.match(/^\/v1\/jobs\/([^/]+)$/);
  if (singleMatch) {
    if (!requireAuth(req, res)) return;
    const id = decodeURIComponent(singleMatch[1]);
    if (req.method === 'GET') {
      const job = jobs.get(id);
      if (!job) return sendJson(res, 404, { error: 'job_not_found' });
      sendJson(res, 200, { job });
      return;
    }
    if (req.method === 'DELETE') {
      jobs.delete(id);
      sendJson(res, 200, { ok: true, deleted: true });
      return;
    }
  }

  sendJson(res, 404, { error: 'not_found' });
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname !== '/v1/events') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const ticket = url.searchParams.get('ticket') || '';
  const exp = tickets.get(ticket);
  if (!exp || exp < Date.now()) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  // Single-use ticket
  tickets.delete(ticket);

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'),
  );

  sockets.add(socket);
  socket.write(encodeWsTextFrame(JSON.stringify({ type: 'connected', serverTime: Date.now() })));

  socket.on('data', (buf) => {
    // Handle masked client 'ping' text frame -> respond 'pong'
    if (buf.length >= 6 && (buf[0] & 0x0f) === 0x1) {
      const len = buf[1] & 0x7f;
      if (len === 4 && buf.length >= 10) {
        const mask = buf.subarray(2, 6);
        const decoded = Buffer.alloc(4);
        for (let i = 0; i < 4; i++) decoded[i] = buf[6 + i] ^ mask[i];
        if (decoded.toString('utf8') === 'ping') {
          socket.write(encodeWsTextFrame('pong'));
        }
      }
    }
  });

  const remove = () => sockets.delete(socket);
  socket.on('close', remove);
  socket.on('error', remove);
});

server.listen(PORT, '127.0.0.1', () => {
  const token = Buffer.from(
    JSON.stringify({ url: `http://127.0.0.1:${PORT}`, key: DEMO_KEY }),
  ).toString('base64');
  console.log(`Splicy mock BYOE server listening on http://127.0.0.1:${PORT}`);
  console.log(`API Key:     ${DEMO_KEY}`);
  console.log(`Setup Token: ${token}`);
});
