const fs = require('fs');
const http = require('http');
const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { Server } = require('socket.io');

const store = require('./store');
const playerState = require('./playerState');
const extractor = require('./extractor');

const ALLOWED_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.webm',
  '.mov',
  '.avi',
  '.m4v',
  '.flv',
  '.wmv',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.aac',
]);

function createServer({ port, publicUrl, botController }) {
  store.ensureDirectories();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'DELETE'],
    },
  });

  app.use(cors());
  app.use(express.json());

  // Serve uploaded videos with HTTP Range support for smooth seeking
  app.use(
    '/uploads',
    express.static(store.UPLOADS_DIR, {
      acceptRanges: true,
      setHeaders: (res, filePath) => {
        if (filePath.toLowerCase().endsWith('.mkv')) {
          res.setHeader('Content-Type', 'video/x-matroska');
        }
      },
    })
  );

  // Serve frontend
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, store.UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const base = path
        .basename(file.originalname, ext)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 60);
      cb(null, `${Date.now()}-${base}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: {
      fileSize: 5 * 1024 * 1024 * 1024, // 5 GB max
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (ALLOWED_EXTENSIONS.has(ext) || file.mimetype.startsWith('video/') || file.mimetype.startsWith('audio/')) {
        cb(null, true);
      } else {
        cb(new Error(`Unsupported file type: ${ext || file.mimetype}`));
      }
    },
  });

  // --- Health & Config ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, botReady: playerState.botReady });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      publicUrl,
      clientId: process.env.DISCORD_CLIENT_ID || '',
      discordConfigured: Boolean(process.env.DISCORD_TOKEN && process.env.DISCORD_TOKEN !== 'your_discord_bot_token_here'),
    });
  });

  // --- Media Library API ---
  app.get('/api/media', (_req, res) => {
    res.json({ items: store.getAllMedia() });
  });

  const chunkUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 }, // up to 20 MB per chunk
  });

  app.post('/api/media/upload-chunk', chunkUpload.single('chunk'), (req, res) => {
    const { uploadId, chunkIndex } = req.body || {};
    if (!uploadId || chunkIndex === undefined || !req.file) {
      return res.status(400).json({ error: 'uploadId, chunkIndex, and chunk are required' });
    }
    const safeId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, '');
    const idx = Number(chunkIndex);
    if (!safeId || Number.isNaN(idx) || idx < 0) {
      return res.status(400).json({ error: 'Invalid chunk parameters' });
    }
    const chunkDir = path.join(store.UPLOADS_DIR, '.chunks', safeId);
    fs.mkdirSync(chunkDir, { recursive: true });
    fs.writeFileSync(path.join(chunkDir, `${idx}.part`), req.file.buffer);
    return res.json({ ok: true, chunkIndex: idx });
  });

  app.post('/api/media/upload-complete', async (req, res) => {
    const { uploadId, totalChunks, originalName, mimeType, title, size } = req.body || {};
    const safeId = String(uploadId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const count = Number(totalChunks);
    if (!safeId || !originalName || Number.isNaN(count) || count <= 0) {
      return res.status(400).json({ error: 'Invalid upload completion payload' });
    }

    const chunkDir = path.join(store.UPLOADS_DIR, '.chunks', safeId);
    const ext = path.extname(originalName).toLowerCase();
    const base = path
      .basename(originalName, ext)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 60);
    const finalFilename = `${Date.now()}-${base}${ext}`;
    const finalPath = path.join(store.UPLOADS_DIR, finalFilename);

    try {
      const writeStream = fs.createWriteStream(finalPath);
      for (let i = 0; i < count; i += 1) {
        const partPath = path.join(chunkDir, `${i}.part`);
        if (!fs.existsSync(partPath)) {
          writeStream.destroy();
          if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
          return res.status(400).json({ error: `Missing chunk ${i}` });
        }
        await new Promise((resolve, reject) => {
          const readStream = fs.createReadStream(partPath);
          readStream.on('error', reject);
          readStream.on('end', resolve);
          readStream.pipe(writeStream, { end: false });
        });
      }
      await new Promise((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
        writeStream.end();
      });

      fs.rmSync(chunkDir, { recursive: true, force: true });

      const item = store.addUploadedMedia({
        title: (title || '').trim() || originalName,
        filename: finalFilename,
        originalName,
        mimeType: mimeType || 'video/mp4',
        size: Number(size) || fs.statSync(finalPath).size,
      });

      io.emit('media:updated', store.getAllMedia());
      return res.status(201).json({ item });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to assemble upload' });
    }
  });

  app.post('/api/media/upload', (req, res) => {
    upload.single('video')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Upload failed' });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'No video file provided' });
      }
      const title = (req.body.title || '').trim() || req.file.originalname;
      const item = store.addUploadedMedia({
        title,
        filename: req.file.filename,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        size: req.file.size,
      });

      io.emit('media:updated', store.getAllMedia());
      return res.status(201).json({ item });
    });
  });

  app.post('/api/media/link', async (req, res) => {
    let title = String(req.body?.title || '').trim();
    const url = String(req.body?.url || '').trim();

    if (!url) {
      return res.status(400).json({ error: 'Video/Movie URL is required' });
    }
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return res.status(400).json({ error: 'URL must start with http:// or https://' });
      }
    } catch {
      return res.status(400).json({ error: 'Invalid URL format' });
    }

    if (!title) {
      try {
        const extracted = await extractor.extractMedia(url);
        if (extracted?.title) title = extracted.title;
      } catch {
        // Fallback to URL if title auto-detection fails (e.g. bot check)
      }
    } else {
      // Warm extraction cache in background
      extractor.extractMedia(url).catch(() => {});
    }

    const item = store.addLinkMedia({
      title: title || url,
      url,
    });

    io.emit('media:updated', store.getAllMedia());
    return res.status(201).json({ item });
  });

  app.get('/api/stream/:id', async (req, res) => {
    const item = store.getMediaById(req.params.id);
    if (!item) {
      return res.status(404).json({ error: 'Media item not found' });
    }

    if (item.type === 'upload') {
      const filePath = store.getLocalFilePath(item);
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Uploaded file not found on disk' });
      }
      return res.sendFile(filePath);
    }

    try {
      const { videoUrl, httpHeaders } = await extractor.resolveVideoUrl(item.url);
      if (!videoUrl) {
        return res.status(502).json({ error: 'No playable video stream found' });
      }

      const fetchHeaders = {};
      if (httpHeaders && typeof httpHeaders === 'object') {
        for (const [k, v] of Object.entries(httpHeaders)) {
          if (k && v && k.toLowerCase() !== 'host') {
            fetchHeaders[k] = v;
          }
        }
      }
      if (req.headers.range) {
        fetchHeaders.Range = req.headers.range;
      }

      const controller = new AbortController();
      req.on('close', () => controller.abort());

      const upstream = await fetch(videoUrl, {
        headers: fetchHeaders,
        signal: controller.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({ error: `Upstream returned ${upstream.status}` });
      }

      res.status(upstream.status);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }

      if (!upstream.body) {
        return res.end();
      }
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      return nodeStream.pipe(res);
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error('[StreamProxy] Error:', err.message);
      if (!res.headersSent) {
        return res.status(502).json({ error: err.message || 'Failed to stream link' });
      }
    }
  });

  app.delete('/api/media/:id', (req, res) => {
    const { id } = req.params;
    if (playerState.currentMedia && playerState.currentMedia.id === id) {
      playerState.stop();
    }
    const removed = store.deleteMedia(id);
    if (!removed) {
      return res.status(404).json({ error: 'Media item not found' });
    }
    io.emit('media:updated', store.getAllMedia());
    return res.json({ removed });
  });

  // --- Player & Watch Party API ---
  app.get('/api/state', (_req, res) => {
    res.json(playerState.getSnapshot());
  });

  app.post('/api/player/play', (req, res) => {
    const { id, startAtSeconds } = req.body || {};
    const item = store.getMediaById(id);
    if (!item) {
      return res.status(404).json({ error: 'Media item not found' });
    }
    playerState.play(item, startAtSeconds || 0);
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/queue', (req, res) => {
    const { id } = req.body || {};
    const item = store.getMediaById(id);
    if (!item) {
      return res.status(404).json({ error: 'Media item not found' });
    }
    const result = playerState.enqueue(item);
    return res.json({ ...result, state: playerState.getSnapshot() });
  });

  app.delete('/api/player/queue/:index', (req, res) => {
    const index = Number(req.params.index);
    const removed = playerState.removeFromQueue(index);
    if (!removed) {
      return res.status(404).json({ error: 'Queue item not found' });
    }
    return res.json({ removed, state: playerState.getSnapshot() });
  });

  app.post('/api/player/pause', (_req, res) => {
    playerState.pause();
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/resume', (_req, res) => {
    playerState.resume();
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/seek', (req, res) => {
    const seconds = Number(req.body?.seconds);
    if (Number.isNaN(seconds) || seconds < 0) {
      return res.status(400).json({ error: 'Invalid seek position' });
    }
    playerState.seek(seconds);
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/stop', (_req, res) => {
    playerState.stop();
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/next', (_req, res) => {
    playerState.next();
    return res.json({ state: playerState.getSnapshot() });
  });

  app.post('/api/player/volume', (req, res) => {
    const volume = Number(req.body?.volume);
    if (Number.isNaN(volume)) {
      return res.status(400).json({ error: 'Invalid volume' });
    }
    playerState.setVolume(volume);
    return res.json({ state: playerState.getSnapshot() });
  });

  // --- Discord Voice Channel API ---
  app.get('/api/discord/channels', (_req, res) => {
    if (!botController) {
      return res.json({ channels: [] });
    }
    return res.json({ channels: botController.listVoiceChannels() });
  });

  app.post('/api/discord/join', async (req, res) => {
    if (!botController) {
      return res.status(503).json({ error: 'Discord bot is not initialized' });
    }
    const { guildId, channelId } = req.body || {};
    if (!guildId || !channelId) {
      return res.status(400).json({ error: 'guildId and channelId are required' });
    }
    try {
      const vcInfo = await botController.joinVoiceChannelById(guildId, channelId);
      return res.json({ vc: vcInfo, state: playerState.getSnapshot() });
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Failed to join voice channel' });
    }
  });

  app.post('/api/discord/leave', (_req, res) => {
    if (botController) {
      botController.leaveVoiceChannel();
    }
    return res.json({ state: playerState.getSnapshot() });
  });

  // --- Socket.IO Real-time Sync ---
  playerState.on('stateChange', (snapshot) => {
    io.emit('state:sync', snapshot);
  });

  io.on('connection', (socket) => {
    socket.emit('state:sync', playerState.getSnapshot());
    socket.emit('media:updated', store.getAllMedia());

    socket.on('player:play', ({ id, startAtSeconds }) => {
      const item = store.getMediaById(id);
      if (item) playerState.play(item, startAtSeconds || 0);
    });

    socket.on('player:pause', () => playerState.pause());
    socket.on('player:resume', () => playerState.resume());
    socket.on('player:seek', ({ seconds }) => playerState.seek(seconds));
    socket.on('player:stop', () => playerState.stop());
    socket.on('player:next', () => playerState.next());
  });

  return {
    app,
    server,
    io,
    start: () =>
      new Promise((resolve, reject) => {
        let currentPort = port;
        let attempts = 0;

        const onError = (err) => {
          if (err.code === 'EADDRINUSE' && attempts < 10) {
            attempts += 1;
            const prevPort = currentPort;
            currentPort += 1;
            console.warn(`[Web] Port ${prevPort} is in use, trying port ${currentPort}...`);
            server.listen(currentPort);
            return;
          }
          reject(err);
        };

        server.on('error', onError);
        server.listen(currentPort, () => {
          server.removeListener('error', onError);
          const displayUrl = publicUrl.includes(`:${port}`)
            ? publicUrl.replace(`:${port}`, `:${currentPort}`)
            : `http://localhost:${currentPort}`;
          console.log(`[Web] Aura Clips Watch Party & Upload Portal running at ${displayUrl} (port ${currentPort})`);
          resolve(currentPort);
        });
      }),
  };
}

module.exports = { createServer };
