'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const mime = require('mime-types');
const { openDatabase } = require('./db');
const { importZipFile } = require('./importer');
const { renderRichContent } = require('./rich-content');
const { renderComponentLab } = require('./component-lab');

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

function sendJson(response, statusCode, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(body);
}

function safeFilename(value) {
  let name = String(value || 'chatgpt-export.zip');
  try { name = decodeURIComponent(name); } catch (_) {}
  name = path.basename(name).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim();
  return (name || 'chatgpt-export.zip').slice(0, 160);
}

function parseLimit(value, fallback, maximum) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number < 1) return fallback;
  return Math.min(number, maximum);
}

function makeFtsQuery(value) {
  const tokens = String(value || '').trim().split(/[^\p{L}\p{N}_-]+/u).filter(Boolean).slice(0, 12);
  if (!tokens.length) return '';
  return tokens.map(token => '"' + token.replace(/"/g, '""') + '"*').join(' AND ');
}

function readSources(metadata) {
  return [metadata.content_references, metadata.contentReferences, metadata.citations].find(Array.isArray) || [];
}

function citationId(ref) {
  if (typeof ref === 'string') return /^turn\d+[a-z]+\d+$/i.test(ref) ? ref : null;
  if (!Number.isInteger(ref?.turn_index) || !Number.isInteger(ref.ref_index) ||
      !/^[a-z]+$/i.test(ref.ref_type || '')) return null;
  return 'turn' + ref.turn_index + ref.ref_type + ref.ref_index;
}

function prepareCitations(text, metadata) {
  const sources = [];
  for (const reference of readSources(metadata)) {
    if (!reference || typeof reference !== 'object') continue;
    sources.push(reference);
    const items = [reference.items, reference.sources, reference.fallback_items]
      .flatMap(list => Array.isArray(list) ? list : []);
    for (const item of items) {
      if (!item?.url) continue;
      for (const ref of Array.isArray(item.refs) ? item.refs : []) {
        const id = citationId(ref);
        if (id) sources.push({ ...item, id });
      }
    }
    const original = reference.matched_text;
    if (typeof original !== 'string' || !/^\uE200[^\uE201]*\uE201$/u.test(original)) continue;
    if (reference.type === 'hidden') {
      text = text.replaceAll(original, '');
    } else if (original.startsWith('\uE200cite')) {
      const ids = original.slice(1, -1).split('\uE202').slice(1).map(citationId).filter(Boolean);
      const preferred = items.find(item => item?.url);
      for (const id of ids) {
        if (preferred && !sources.some(source => source.id === id)) sources.push({ ...preferred, id });
      }
      if (ids.length) text = text.replaceAll(original, '<Cite refs={' + JSON.stringify(ids) + '}/>');
    }
  }
  return { text, sources };
}

function normalizedAssetName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function replaceAssetMarkers(content, assets) {
  const list = Array.isArray(assets) ? assets : [];
  let text = String(content || '');
  text = text.replace(/<!--\s*image:([^>]+?)\s*-->/g, (_, rawPointer) => {
    const pointer = normalizedAssetName(rawPointer.trim());
    const asset = list.find(item => item.kind === 'image' &&
      (normalizedAssetName(item.filename).includes(pointer) || normalizedAssetName(item.archive_path).includes(pointer)));
    if (!asset) return '\n\n[图片资源未找到：' + rawPointer.trim() + ']\n\n';
    return '\n\n![图片](/api/assets/' + asset.sha256 + ')\n\n';
  });
  text = text.replace(/<!--\s*file:([^>]+?)\s*-->/g, (_, rawKey) => {
    let key = rawKey.trim();
    try { key = decodeURIComponent(key); } catch (_) {}
    const needle = normalizedAssetName(key);
    const asset = list.find(item => item.kind === 'file' &&
      (normalizedAssetName(item.filename) === needle ||
       normalizedAssetName(item.filename).includes(needle) ||
       normalizedAssetName(item.archive_path).includes(needle)));
    if (!asset) return '\n\n[附件：' + key.replace(/[<>]/g, '') + ']\n\n';
    return '\n\n[附件：' + asset.filename + '](/api/assets/' + asset.sha256 + ')\n\n';
  });
  return text;
}

function getConversationAssets(db, conversation) {
  return db.prepare(
    'SELECT al.archive_path, al.base_dir, al.filename, al.kind, al.sha256, a.size, a.mime_type ' +
    'FROM import_conversations ic ' +
    'JOIN asset_locations al ON al.import_id = ic.import_id ' +
    'JOIN assets a ON a.sha256 = al.sha256 ' +
    'WHERE ic.conversation_id = ? AND al.base_dir = ? ' +
    'ORDER BY (SELECT created_at FROM import_jobs WHERE id = al.import_id) DESC, al.archive_path'
  ).all(conversation.id, conversation.project_path || '');
}

function renderMessageRow(message, assets) {
  let metadata = {};
  try { metadata = JSON.parse(message.metadata_json || '{}') || {}; } catch (_) {}
  const content = replaceAssetMarkers(message.content_text, assets);
  const citations = prepareCitations(content, metadata);
  return {
    id: message.message_id,
    sequence: message.sequence,
    role: message.role,
    authorName: message.author_name,
    channel: message.channel,
    createdAt: message.created_at,
    contentHtml: renderRichContent(citations.text, { sources: citations.sources, assets })
  };
}

// Raw archives and the SQLite index also retain branches, tools, and internal records.
const VISIBLE_MESSAGE = `
  m.role IN ('user', 'assistant')
  AND COALESCE(NULLIF(m.recipient, ''), 'all') = 'all'
  AND COALESCE(m.channel, '') <> 'analysis'
  AND COALESCE(m.content_type, 'text') IN ('text', 'multimodal_text', 'code')
  AND TRIM(m.content_text, char(9, 10, 13, 32)) <> ''
  AND CASE WHEN json_valid(m.metadata_json)
    THEN COALESCE(json_extract(m.metadata_json, '$.is_visually_hidden_from_conversation'), 0) <> 1
    ELSE 1 END
  AND (m.is_current_path = 1 OR NOT EXISTS (
    SELECT 1 FROM messages active
    WHERE active.conversation_id = m.conversation_id AND active.is_current_path = 1
  ))`;

function getMessagePage(db, conversation, params, includeCount = false) {
  const limit = parseLimit(params.get('limit'), 80, MAX_PAGE_SIZE);
  const beforeValue = params.get('before');
  const before = beforeValue == null ? null : Number.parseInt(beforeValue, 10);
  const hasBefore = Number.isFinite(before);
  const visible = ' FROM messages m WHERE conversation_id = ? AND ' + VISIBLE_MESSAGE;
  const rows = db.prepare(
    'SELECT message_id, sequence, role, author_name, channel, created_at, content_text, metadata_json' +
    visible + (hasBefore ? ' AND sequence < ?' : '') + ' ORDER BY sequence DESC LIMIT ?'
  ).all(conversation.id, ...(hasBefore ? [before] : []), limit + 1);
  const hasOlder = rows.length > limit;
  if (hasOlder) rows.pop();
  rows.reverse();
  const assets = getConversationAssets(db, conversation);
  const items = rows.map(message => renderMessageRow(message, assets));
  return {
    items,
    hasOlder,
    nextBefore: hasOlder ? rows[0].sequence : null,
    ...(includeCount ? { count: db.prepare('SELECT COUNT(*) AS count' + visible).get(conversation.id).count } : {})
  };
}

function searchConversations(db, query, limit, offset, project = '') {
  const normalized = String(query || '').trim().slice(0, 256);
  const match = makeFtsQuery(normalized);
  const projectClause = project ? ' AND c.project_title = ?' : '';
  const projectArgs = project ? [project] : [];

  // unicode61 is not a substring tokenizer for CJK text; use LIKE for reliable Chinese/Japanese/Korean search.
  if (match && db.ftsEnabled && !/[\u3400-\u9fff]/.test(normalized)) {
    try {
      const where = '(c.id IN (' +
        'SELECT DISTINCT conversation_id FROM messages_fts WHERE messages_fts MATCH ?' +
        ') OR c.id IN (' +
        'SELECT conversation_id FROM conversations_fts WHERE conversations_fts MATCH ?' +
        '))' + projectClause;
      const total = db.prepare('SELECT COUNT(*) AS count FROM conversations c WHERE ' + where)
        .get(match, match, ...projectArgs).count;
      const items = db.prepare(
        'SELECT c.id, c.title, c.project_title, c.updated_at, c.message_count ' +
        'FROM conversations c WHERE ' + where +
        ' ORDER BY c.updated_at DESC LIMIT ? OFFSET ?'
      ).all(match, match, ...projectArgs, limit, offset);
      return { items, total };
    } catch (_) {
      // Fall through to substring search for unsupported FTS syntax.
    }
  }

  const like = '%' + normalized.toLowerCase().replace(/[%_]/g, '') + '%';
  const where = '(' +
    'lower(c.title) LIKE ? OR lower(COALESCE(c.project_title, \'\')) LIKE ? OR ' +
    'EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND lower(m.content_text) LIKE ?)' +
    ')' + projectClause;
  const values = [like, like, like, ...projectArgs];
  const total = db.prepare('SELECT COUNT(*) AS count FROM conversations c WHERE ' + where)
    .get(...values).count;
  const items = db.prepare(
    'SELECT c.id, c.title, c.project_title, c.updated_at, c.message_count ' +
    'FROM conversations c WHERE ' + where +
    ' ORDER BY c.updated_at DESC LIMIT ? OFFSET ?'
  ).all(...values, limit, offset);
  return { items, total };
}
function createSizeGuard(maxBytes) {
  let received = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new Error('上传文件超过 20 GiB 限制'));
        return;
      }
      callback(null, chunk);
    }
  });
}

function isAllowedOrigin(origin, port) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]') &&
      Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === Number(port);
  } catch (_) {
    return false;
  }
}

function createServer(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.CHATGPT_EXPORT_DATA_DIR || 'data');
  const dbPath = options.dbPath || path.join(dataDir, 'chatgpt.sqlite');
  const publicDir = path.resolve(options.publicDir || path.join(__dirname, '..', 'app', 'public'));
  const host = options.host || process.env.HOST || '127.0.0.1';
  const port = Number(options.port ?? process.env.PORT ?? 4317);
  const db = options.db || openDatabase(dbPath);
  const importWorkers = new Set();

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);

    try {
      if (request.method === 'GET' && pathname === '/component-lab') {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; media-src 'self'; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff'
        });
        response.end(renderComponentLab());
        return;
      }
      if (request.method === 'GET' && pathname === '/api/health') {
        sendJson(response, 200, { ok: true, database: dbPath, fts: Boolean(db.ftsEnabled) });
        return;
      }

      if (request.method === 'GET' && pathname === '/api/stats') {
        const conversations = db.prepare('SELECT COUNT(*) AS count FROM conversations').get().count;
        const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
        const assets = db.prepare('SELECT COUNT(*) AS count FROM assets').get().count;
        const imports = db.prepare("SELECT COUNT(*) AS count FROM import_jobs WHERE status = 'completed'").get().count;
        const bytes = db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM assets').get().bytes;
        sendJson(response, 200, { conversations, messages, assets, imports, assetBytes: bytes, fts: Boolean(db.ftsEnabled) });
        return;
      }

      if (request.method === 'GET' && pathname === '/api/conversations') {
        const limit = parseLimit(url.searchParams.get('limit'), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
        const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
        const query = String(url.searchParams.get('q') || '').trim();
        const project = String(url.searchParams.get('project') || '').trim();
        let result;
        if (query) {
          result = searchConversations(db, query, limit, offset, project);
        } else {
          const where = project ? 'WHERE project_title = ?' : '';
          const values = project ? [project] : [];
          const total = db.prepare('SELECT COUNT(*) AS count FROM conversations ' + where).get(...values).count;
          const items = db.prepare(
            'SELECT id, title, project_title, updated_at, message_count FROM conversations ' +
            where + ' ORDER BY updated_at DESC LIMIT ? OFFSET ?'
          ).all(...values, limit, offset);
          result = { items, total };
        }
        sendJson(response, 200, {
          items: result.items,
          total: result.total,
          limit,
          offset,
          hasMore: offset + result.items.length < result.total
        });
        return;
      }

      const messagesMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
      if (request.method === 'GET' && messagesMatch) {
        const conversation = db.prepare('SELECT id, title, project_title, project_path, created_at, updated_at, message_count FROM conversations WHERE id = ?').get(messagesMatch[1]);
        if (!conversation) {
          sendJson(response, 404, { error: 'Conversation not found' });
          return;
        }
        sendJson(response, 200, getMessagePage(db, conversation, url.searchParams));
        return;
      }

      const conversationMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/);
      if (request.method === 'GET' && conversationMatch) {
        const conversation = db.prepare('SELECT id, title, project_title, project_path, created_at, updated_at, message_count FROM conversations WHERE id = ?').get(conversationMatch[1]);
        if (!conversation) {
          sendJson(response, 404, { error: 'Conversation not found' });
          return;
        }
        const page = getMessagePage(db, conversation, url.searchParams, true);
        sendJson(response, 200, {
          id: conversation.id,
          title: conversation.title,
          projectTitle: conversation.project_title,
          createdAt: conversation.created_at,
          updatedAt: conversation.updated_at,
          messageCount: page.count,
          messages: page.items,
          hasOlder: page.hasOlder,
          nextBefore: page.nextBefore
        });
        return;
      }

      const importMatch = pathname.match(/^\/api\/imports\/([^/]+)$/);
      if (request.method === 'GET' && importMatch) {
        const job = db.prepare(
          'SELECT id, filename, status, total_entries, processed_entries, total_bytes, processed_bytes, conversations_added, conversations_updated, conversations_skipped, messages_imported, assets_added, error, created_at, started_at, finished_at FROM import_jobs WHERE id = ?'
        ).get(importMatch[1]);
        if (!job) {
          sendJson(response, 404, { error: 'Import job not found' });
          return;
        }
        sendJson(response, 200, job);
        return;
      }

      if (request.method === 'POST' && pathname === '/api/import') {
        if (!isAllowedOrigin(request.headers.origin, server.address().port)) {
          sendJson(response, 403, { error: 'Cross-origin upload is not allowed' });
          return;
        }
        const declaredLength = Number(request.headers['content-length'] || 0);
        if (declaredLength > MAX_UPLOAD_BYTES) {
          sendJson(response, 413, { error: '上传文件超过 20 GiB 限制' });
          return;
        }
        const jobId = crypto.randomUUID();
        const filename = safeFilename(request.headers['x-file-name']);
        const tempDir = path.join(dataDir, 'tmp');
        const archivePath = path.join(tempDir, jobId + '.zip');
        await fsp.mkdir(tempDir, { recursive: true });
        db.prepare(
          'INSERT INTO import_jobs (id, filename, status, created_at) VALUES (?, ?, ?, ?)'
        ).run(jobId, filename, 'uploading', Date.now());

        try {
          await pipeline(request, createSizeGuard(MAX_UPLOAD_BYTES), fs.createWriteStream(archivePath, { flags: 'wx' }));
        } catch (error) {
          await fsp.rm(archivePath, { force: true }).catch(() => {});
          db.prepare('UPDATE import_jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?')
            .run('failed', error.message, Date.now(), jobId);
          sendJson(response, 413, { error: error.message, jobId });
          return;
        }

        db.prepare('UPDATE import_jobs SET status = ? WHERE id = ?').run('queued', jobId);
        sendJson(response, 202, { jobId, status: 'queued', filename });
        if (options.db) {
          // In-memory databases are not shared between worker threads; keep test/custom DBs on this connection.
          setImmediate(() => {
            importZipFile({
              db,
              archivePath,
              dataDir,
              jobId,
              filename,
              deleteArchiveOnFinish: true
            }).catch(error => {
              console.error('[ChatGPT Exporter] Import failed:', error);
            });
          });
        } else {
          // Keep ZIP decompression, JSON parsing, and synchronous SQLite writes off the HTTP event loop.
          const worker = new Worker(path.join(__dirname, 'import-worker.js'), {
            workerData: { dbPath, dataDir, archivePath, jobId, filename }
          });
          importWorkers.add(worker);
          let workerMessageReceived = false;
          let failureHandled = false;
          const markWorkerFailed = error => {
            if (failureHandled) return;
            failureHandled = true;
            try {
              db.prepare('UPDATE import_jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?')
                .run('failed', error.message || String(error), Date.now(), jobId);
            } catch (_) {}
            fsp.rm(archivePath, { force: true }).catch(() => {});
            console.error('[ChatGPT Exporter] Import worker failed:', error);
          };
          worker.on('message', message => {
            workerMessageReceived = true;
            if (!message || !message.ok) {
              markWorkerFailed(new Error(message && message.error ? message.error : 'Import worker returned an invalid result'));
            }
          });
          worker.on('error', markWorkerFailed);
          worker.on('exit', code => {
            importWorkers.delete(worker);
            if (!workerMessageReceived || code !== 0) {
              markWorkerFailed(new Error('Import worker exited unexpectedly with code ' + code));
            }
          });
        }
        return;
      }

      const assetMatch = pathname.match(/^\/api\/assets\/([a-f0-9]{64})$/i);
      if (request.method === 'GET' && assetMatch) {
        const asset = db.prepare('SELECT storage_path, size, mime_type FROM assets WHERE sha256 = ?').get(assetMatch[1].toLowerCase());
        if (!asset) {
          sendJson(response, 404, { error: 'Asset not found' });
          return;
        }
        const stat = await fsp.stat(asset.storage_path).catch(() => null);
        if (!stat || !stat.isFile()) {
          sendJson(response, 404, { error: 'Asset file is missing' });
          return;
        }
        const mimeType = String(asset.mime_type || 'application/octet-stream').toLowerCase();
        const safeInline = /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(mimeType) ||
          mimeType.startsWith('audio/') || mimeType.startsWith('video/');
        response.writeHead(200, {
          'Content-Type': mimeType,
          'Content-Length': stat.size,
          'Content-Disposition': safeInline ? 'inline' : 'attachment',
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'X-Content-Security-Policy': "default-src 'none'; sandbox; base-uri 'none'",
          'Content-Security-Policy': "default-src 'none'; sandbox; base-uri 'none'",
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin'
        });
        fs.createReadStream(asset.storage_path).pipe(response);
        return;
      }

      if (request.method === 'GET' && pathname.startsWith('/api/')) {
        sendJson(response, 404, { error: 'API route not found' });
        return;
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'Method not allowed' });
        return;
      }

      const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const filePath = path.resolve(publicDir, relative);
      if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
        sendJson(response, 403, { error: 'Invalid path' });
        return;
      }
      const stat = await fsp.stat(filePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        sendJson(response, 404, { error: 'Not found' });
        return;
      }
      const contentType = mime.lookup(filePath) || 'application/octet-stream';
      response.writeHead(200, {
        'Content-Type': contentType + (contentType.startsWith('text/') || contentType.includes('javascript') ? '; charset=utf-8' : ''),
        'Content-Length': stat.size,
        'Cache-Control': filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      });
      if (request.method === 'HEAD') response.end();
      else fs.createReadStream(filePath).pipe(response);
    } catch (error) {
      console.error('[ChatGPT Exporter] Request failed:', error);
      if (!response.headersSent) sendJson(response, 500, { error: 'Internal server error' });
      else response.destroy(error);
    }
  });

  server.on('close', () => {
    if (options.db) return;
    const closeWhenIdle = () => {
      if (!importWorkers.size && db.open) db.close();
    };
    if (!importWorkers.size) closeWhenIdle();
    else importWorkers.forEach(worker => worker.once('exit', closeWhenIdle));
  });

  return {
    server,
    db,
    dataDir,
    host,
    port,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      });
    }
  };
}

async function startServer(options = {}) {
  const host = options.host || process.env.HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && process.env.CHATGPT_EXPORT_ALLOW_REMOTE !== '1') {
    throw new Error('Remote binding is disabled. Set CHATGPT_EXPORT_ALLOW_REMOTE=1 only if you understand the security implications.');
  }
  const app = createServer({ ...options, host });
  const address = await app.listen();
  console.log('ChatGPT SQLite Reader: http://' + host + ':' + address.port);
  console.log('Database: ' + path.join(app.dataDir, 'chatgpt.sqlite'));
  return app;
}

if (require.main === module) {
  startServer().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  createServer,
  startServer,
  makeFtsQuery,
  replaceAssetMarkers,
  getMessagePage
};
