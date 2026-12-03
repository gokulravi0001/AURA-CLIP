const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DATA_DIR = path.join(__dirname, '..', 'data');
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const MEDIA_FILE = path.join(DATA_DIR, 'media.json');

function ensureDirectories() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  if (!fs.existsSync(MEDIA_FILE)) {
    fs.writeFileSync(MEDIA_FILE, JSON.stringify([], null, 2), 'utf8');
  }
}

function readMediaList() {
  ensureDirectories();
  try {
    const raw = fs.readFileSync(MEDIA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[Store] Failed to read media.json:', err.message);
    return [];
  }
}

function writeMediaList(list) {
  ensureDirectories();
  fs.writeFileSync(MEDIA_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function getAllMedia() {
  return readMediaList();
}

function getMediaById(id) {
  return readMediaList().find((item) => item.id === id) || null;
}

function searchMedia(query) {
  const q = String(query || '').trim().toLowerCase();
  const list = readMediaList();
  if (!q) return list;
  return list.filter((item) => item.title.toLowerCase().includes(q));
}

function addUploadedMedia({ title, filename, originalName, mimeType, size }) {
  const list = readMediaList();
  const item = {
    id: uuidv4(),
    title: title || originalName || 'Untitled Video',
    type: 'upload',
    filename,
    originalName,
    streamUrl: `/uploads/${encodeURIComponent(filename)}`,
    mimeType: mimeType || 'video/mp4',
    size: size || 0,
    addedAt: new Date().toISOString(),
  };
  list.unshift(item);
  writeMediaList(list);
  return item;
}

function addLinkMedia({ title, url }) {
  const list = readMediaList();
  const id = uuidv4();
  const item = {
    id,
    title: title || url,
    type: 'link',
    url,
    streamUrl: `/api/stream/${id}`,
    mimeType: guessMimeFromUrl(url),
    size: null,
    addedAt: new Date().toISOString(),
  };
  list.unshift(item);
  writeMediaList(list);
  return item;
}

function guessMimeFromUrl(url) {
  const lower = String(url).toLowerCase().split('?')[0];
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.m3u8')) return 'application/x-mpegURL';
  return 'video/mp4';
}

function deleteMedia(id) {
  const list = readMediaList();
  const index = list.findIndex((item) => item.id === id);
  if (index === -1) return null;

  const [removed] = list.splice(index, 1);
  writeMediaList(list);

  if (removed.type === 'upload' && removed.filename) {
    const filePath = path.join(UPLOADS_DIR, removed.filename);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch (err) {
        console.error('[Store] Failed to remove uploaded file:', err.message);
      }
    }
  }

  return removed;
}

function getLocalFilePath(item) {
  if (!item || item.type !== 'upload' || !item.filename) return null;
  return path.join(UPLOADS_DIR, item.filename);
}

module.exports = {
  UPLOADS_DIR,
  ensureDirectories,
  getAllMedia,
  getMediaById,
  searchMedia,
  addUploadedMedia,
  addLinkMedia,
  deleteMedia,
  getLocalFilePath,
};
