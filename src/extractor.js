const ytdlp = require('yt-dlp-exec');

const DIRECT_EXT_RE = /\.(mp4|webm|mkv|mov|m4v|avi|flv|wmv|m3u8|mp3|wav|ogg|m4a|aac)(\?.*)?$/i;

// Cache extracted stream info for 20 minutes
const CACHE_TTL_MS = 20 * 60 * 1000;
const cache = new Map();

function isDirectMediaUrl(url) {
  return DIRECT_EXT_RE.test(String(url || '').trim());
}

function pickBestFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats.filter((f) => f && f.url) : [];

  // Prefer progressive HTTP(S) MP4 with both video + audio for browser <video>
  const combined = formats.filter(
    (f) => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none'
  );
  const mp4Combined = combined.filter((f) => f.ext === 'mp4' && /^https?:\/\//i.test(f.url));
  const bestCombined =
    mp4Combined[mp4Combined.length - 1] || combined[combined.length - 1] || null;

  // Fallback video-only if no combined format exists
  const videoOnly = formats.filter((f) => f.vcodec && f.vcodec !== 'none' && f.ext === 'mp4');
  const bestVideo =
    bestCombined ||
    videoOnly[videoOnly.length - 1] ||
    formats.find((f) => f.vcodec && f.vcodec !== 'none') ||
    null;

  // Prefer audio-only for Discord VC ffmpeg, or fallback to combined
  const audioOnly = formats.filter(
    (f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')
  );
  const bestAudio =
    audioOnly[audioOnly.length - 1] || bestCombined || bestVideo || null;

  return {
    title: info?.title || null,
    videoUrl: bestVideo?.url || info?.url || null,
    audioUrl: bestAudio?.url || bestVideo?.url || info?.url || null,
    httpHeaders: bestVideo?.http_headers || info?.http_headers || {},
  };
}

async function extractMedia(url) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) throw new Error('Empty URL');

  if (isDirectMediaUrl(cleanUrl)) {
    return {
      isDirect: true,
      title: null,
      videoUrl: cleanUrl,
      audioUrl: cleanUrl,
      httpHeaders: {},
    };
  }

  const cached = cache.get(cleanUrl);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  let info;
  try {
    info = await ytdlp(cleanUrl, {
      dumpSingleJson: true,
      noWarnings: true,
      noCheckCertificates: true,
      noPlaylist: true,
      extractorArgs: 'youtube:player_client=android,ios,tv_embedded',
    });
  } catch (firstErr) {
    info = await ytdlp(cleanUrl, {
      dumpSingleJson: true,
      noWarnings: true,
      noCheckCertificates: true,
      noPlaylist: true,
    });
  }

  const picked = pickBestFormats(info);
  if (!picked.videoUrl && !picked.audioUrl) {
    throw new Error('Could not extract playable media stream from this URL');
  }

  const data = {
    isDirect: false,
    ...picked,
  };
  cache.set(cleanUrl, { fetchedAt: Date.now(), data });
  return data;
}

async function resolveAudioUrl(url) {
  const data = await extractMedia(url);
  return {
    audioUrl: data.audioUrl || data.videoUrl,
    httpHeaders: data.httpHeaders || {},
  };
}

async function resolveVideoUrl(url) {
  const data = await extractMedia(url);
  return {
    videoUrl: data.videoUrl || data.audioUrl,
    httpHeaders: data.httpHeaders || {},
    isDirect: data.isDirect,
  };
}

module.exports = {
  isDirectMediaUrl,
  extractMedia,
  resolveAudioUrl,
  resolveVideoUrl,
};
