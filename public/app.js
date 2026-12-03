const IS_DISCORD_ACTIVITY =
  window.location.hostname.endsWith('.discordsays.com') ||
  new URLSearchParams(window.location.search).has('frame_id');

const DEFAULT_BACKEND = IS_DISCORD_ACTIVITY
  ? ''
  : window.location.hostname.includes('netlify.app')
    ? 'https://aura-clips-bot.onrender.com'
    : window.location.origin;

const BACKEND_URL = DEFAULT_BACKEND.replace(/\/+$/, '');
let socket = null;
let discordSdk = null;

const els = {
  guildSelect: document.getElementById('guildSelect'),
  botStatusBadge: document.getElementById('botStatusBadge'),
  setupBanner: document.getElementById('setupBanner'),
  vcSelect: document.getElementById('vcSelect'),
  refreshVcBtn: document.getElementById('refreshVcBtn'),
  joinVcBtn: document.getElementById('joinVcBtn'),
  leaveVcBtn: document.getElementById('leaveVcBtn'),
  vcStatusBadge: document.getElementById('vcStatusBadge'),
  playStateBadge: document.getElementById('playStateBadge'),
  nowPlayingTitle: document.getElementById('nowPlayingTitle'),
  nowPlayingMeta: document.getElementById('nowPlayingMeta'),
  watchVideo: document.getElementById('watchVideo'),
  youtubeEmbed: document.getElementById('youtubeEmbed'),
  videoPlaceholder: document.getElementById('videoPlaceholder'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  nextBtn: document.getElementById('nextBtn'),
  stopBtn: document.getElementById('stopBtn'),
  syncBtn: document.getElementById('syncBtn'),
  vcAudioModeToggle: document.getElementById('vcAudioModeToggle'),
  vcVolumeSlider: document.getElementById('vcVolumeSlider'),
  uploadForm: document.getElementById('uploadForm'),
  uploadTitle: document.getElementById('uploadTitle'),
  dropZone: document.getElementById('dropZone'),
  dropZoneText: document.getElementById('dropZoneText'),
  videoFileInput: document.getElementById('videoFileInput'),
  uploadProgressWrap: document.getElementById('uploadProgressWrap'),
  uploadProgressFill: document.getElementById('uploadProgressFill'),
  uploadProgressText: document.getElementById('uploadProgressText'),
  uploadSubmitBtn: document.getElementById('uploadSubmitBtn'),
  linkForm: document.getElementById('linkForm'),
  linkTitle: document.getElementById('linkTitle'),
  linkUrl: document.getElementById('linkUrl'),
  searchInput: document.getElementById('searchInput'),
  mediaList: document.getElementById('mediaList'),
  libraryCount: document.getElementById('libraryCount'),
  queueList: document.getElementById('queueList'),
  queueCount: document.getElementById('queueCount'),
  toast: document.getElementById('toast'),
};

let mediaItems = [];
let allVoiceChannels = [];
let currentState = null;
let selectedFile = null;
let suppressVideoEvents = false;

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3200);
}

function formatBytes(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiFetch(url, options = {}) {
  const fullUrl = url.startsWith('http') ? url : `${BACKEND_URL}${url}`;
  const res = await fetch(fullUrl, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function initDiscordActivity(clientId) {
  if (!IS_DISCORD_ACTIVITY || discordSdk || !clientId) return;
  if (!window.DiscordEmbeddedSDK?.DiscordSDK) return;
  try {
    discordSdk = new window.DiscordEmbeddedSDK.DiscordSDK(clientId);
    await discordSdk.ready();
    if (discordSdk.guildId) {
      els.guildSelect.value = discordSdk.guildId;
      renderVoiceChannelsForGuild();
      if (discordSdk.channelId) {
        els.vcSelect.value = `${discordSdk.guildId}|${discordSdk.channelId}`;
      }
    }
    showToast('Connected inside Discord Activity!');
  } catch (err) {
    console.warn('Discord Activity SDK init failed:', err);
  }
}

async function loadConfigAndChannels() {
  let clientId = '';
  try {
    const cfg = await apiFetch('/api/config');
    clientId = cfg.clientId || '';
    if (!cfg.discordConfigured) {
      els.setupBanner.classList.remove('hidden');
    } else {
      els.setupBanner.classList.add('hidden');
    }
  } catch (err) {
    els.botStatusBadge.textContent = 'Backend Unreachable';
    els.botStatusBadge.className = 'badge badge-warn';
    console.warn('Config fetch failed:', err);
  }
  await Promise.all([refreshVoiceChannels(), refreshStateAndMedia()]);
  await initDiscordActivity(clientId);
}

async function refreshStateAndMedia() {
  try {
    const [state, mediaRes] = await Promise.all([apiFetch('/api/state'), apiFetch('/api/media')]);
    mediaItems = mediaRes.items || [];
    applyState(state);
  } catch (err) {
    console.warn('State/Media fetch failed:', err);
  }
}

function renderVoiceChannelsForGuild() {
  const selectedGuildId = els.guildSelect.value;
  const prevVc = els.vcSelect.value;
  els.vcSelect.innerHTML = '<option value="">Select Voice Channel...</option>';

  const filtered = selectedGuildId
    ? allVoiceChannels.filter((ch) => ch.guildId === selectedGuildId)
    : [];

  for (const ch of filtered) {
    const opt = document.createElement('option');
    opt.value = `${ch.guildId}|${ch.channelId}`;
    opt.textContent = `#${ch.channelName} (${ch.memberCount})`;
    els.vcSelect.appendChild(opt);
  }

  if (prevVc && filtered.some((ch) => `${ch.guildId}|${ch.channelId}` === prevVc)) {
    els.vcSelect.value = prevVc;
  }
}

async function refreshVoiceChannels() {
  try {
    const { channels } = await apiFetch('/api/discord/channels');
    allVoiceChannels = channels || [];

    const prevGuild = els.guildSelect.value;
    const guildsMap = new Map();
    for (const ch of allVoiceChannels) {
      if (!guildsMap.has(ch.guildId)) {
        guildsMap.set(ch.guildId, ch.guildName);
      }
    }

    els.guildSelect.innerHTML = '<option value="">Select Server...</option>';
    for (const [guildId, guildName] of guildsMap.entries()) {
      const opt = document.createElement('option');
      opt.value = guildId;
      opt.textContent = guildName;
      els.guildSelect.appendChild(opt);
    }

    if (prevGuild && guildsMap.has(prevGuild)) {
      els.guildSelect.value = prevGuild;
    } else if (currentState?.vc?.guildId && guildsMap.has(currentState.vc.guildId)) {
      els.guildSelect.value = currentState.vc.guildId;
    } else if (guildsMap.size === 1) {
      els.guildSelect.value = [...guildsMap.keys()][0];
    }

    renderVoiceChannelsForGuild();
  } catch {
    // ignore
  }
}

function renderMediaList() {
  const q = els.searchInput.value.trim().toLowerCase();
  const filtered = q
    ? mediaItems.filter((item) => item.title.toLowerCase().includes(q))
    : mediaItems;

  els.libraryCount.textContent = String(mediaItems.length);

  if (filtered.length === 0) {
    els.mediaList.innerHTML = `<p class="muted small">${
      mediaItems.length === 0 ? 'No movies or video links yet. Upload one above!' : 'No matches found.'
    }</p>`;
    return;
  }

  const activeId = currentState?.currentMedia?.id;
  els.mediaList.innerHTML = filtered
    .map((item) => {
      const isCurrent = item.id === activeId;
      const typeLabel = item.type === 'upload' ? 'Upload' : 'Link';
      const typeClass = item.type === 'upload' ? 'type-upload' : 'type-link';
      const detail = item.type === 'upload' ? formatBytes(item.size) : item.url;

      return `
        <div class="media-item ${isCurrent ? 'active' : ''}">
          <div class="media-info">
            <div class="media-title">${escapeHtml(item.title)}</div>
            <div class="media-meta">
              <span class="type-pill ${typeClass}">${typeLabel}</span>
              <span>${escapeHtml(detail)}</span>
            </div>
          </div>
          <div class="media-actions">
            <button class="btn btn-primary" onclick="playMedia('${item.id}')">Stream</button>
            <button class="btn btn-ghost" onclick="queueMedia('${item.id}')">+ Queue</button>
            <button class="btn btn-ghost" onclick="deleteMediaItem('${item.id}')">✕</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderQueue() {
  const queue = currentState?.queue || [];
  els.queueCount.textContent = String(queue.length);

  if (queue.length === 0) {
    els.queueList.innerHTML = '<p class="muted small">Queue is empty.</p>';
    return;
  }

  els.queueList.innerHTML = queue
    .map(
      (item, idx) => `
      <div class="media-item">
        <div class="media-info">
          <div class="media-title">${idx + 1}. ${escapeHtml(item.title)}</div>
        </div>
        <button class="btn btn-ghost" onclick="removeQueueItem(${idx})">Remove</button>
      </div>
    `
    )
    .join('');
}

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (u.hostname.includes('youtube.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') {
        return parts[1] || null;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function syncVideoElement(state) {
  const media = state.currentMedia;
  if (!media) {
    els.videoPlaceholder.classList.remove('hidden');
    els.youtubeEmbed.classList.add('hidden');
    els.youtubeEmbed.removeAttribute('src');
    els.watchVideo.classList.remove('hidden');
    els.watchVideo.removeAttribute('src');
    els.watchVideo.removeAttribute('data-media-id');
    els.watchVideo.load();
    return;
  }

  els.videoPlaceholder.classList.add('hidden');
  els.youtubeEmbed.classList.add('hidden');
  els.watchVideo.classList.remove('hidden');

  const targetSrc =
    media.type === 'link'
      ? `${BACKEND_URL}/api/stream/${media.id}`
      : media.streamUrl.startsWith('http')
        ? media.streamUrl
        : `${BACKEND_URL}${media.streamUrl}`;

  suppressVideoEvents = true;
  if (els.watchVideo.getAttribute('data-media-id') !== media.id) {
    els.watchVideo.setAttribute('data-media-id', media.id);
    els.watchVideo.onerror = () => {
      const ytId = media.type === 'link' ? extractYouTubeId(media.url) : null;
      if (ytId) {
        els.watchVideo.classList.add('hidden');
        els.youtubeEmbed.classList.remove('hidden');
        const startSec = Math.floor(state.positionSeconds || 0);
        els.youtubeEmbed.src = `https://www.youtube.com/embed/${ytId}?autoplay=1&start=${startSec}`;
      }
    };
    els.watchVideo.src = targetSrc;
    els.watchVideo.load();
  }

  const targetTime = state.positionSeconds || 0;
  const applyPlayback = () => {
    if (Math.abs((els.watchVideo.currentTime || 0) - targetTime) > 1.5) {
      try {
        els.watchVideo.currentTime = targetTime;
      } catch {
        // ignore until metadata loads
      }
    }
    if (state.isPlaying) {
      els.watchVideo.play().catch(() => {
        // Browser autoplay policy might require user gesture
      });
    } else {
      els.watchVideo.pause();
    }
    setTimeout(() => {
      suppressVideoEvents = false;
    }, 250);
  };

  if (els.watchVideo.readyState >= 1) {
    applyPlayback();
  } else {
    els.watchVideo.onloadedmetadata = () => {
      applyPlayback();
    };
  }
}

function applyState(state) {
  currentState = state;

  // Bot badge
  if (state.botReady) {
    els.botStatusBadge.textContent = `Bot Online: ${state.botTag}`;
    els.botStatusBadge.className = 'badge badge-ok';
  } else {
    els.botStatusBadge.textContent = 'Bot Offline';
    els.botStatusBadge.className = 'badge badge-warn';
  }

  // VC badge
  if (state.vc?.connected) {
    els.vcStatusBadge.textContent = `VC: #${state.vc.channelName}`;
    els.vcStatusBadge.className = 'badge badge-ok';
    els.leaveVcBtn.classList.remove('hidden');
  } else {
    els.vcStatusBadge.textContent = 'VC: Disconnected';
    els.vcStatusBadge.className = 'badge badge-muted';
    els.leaveVcBtn.classList.add('hidden');
  }

  // Now playing
  if (state.currentMedia) {
    els.nowPlayingTitle.textContent = state.currentMedia.title;
    els.nowPlayingMeta.textContent =
      state.currentMedia.type === 'upload'
        ? 'Streaming uploaded video in Watch Party & Discord VC'
        : `Streaming link: ${state.currentMedia.url}`;
    els.playStateBadge.textContent = state.isPlaying ? 'Playing' : 'Paused';
    els.playStateBadge.className = state.isPlaying ? 'badge badge-ok' : 'badge badge-warn';
    els.playPauseBtn.textContent = state.isPlaying ? 'Pause' : 'Play';
    els.playPauseBtn.disabled = false;
    els.nextBtn.disabled = false;
    els.stopBtn.disabled = false;
    els.syncBtn.disabled = false;
  } else {
    els.nowPlayingTitle.textContent = 'No Movie or Video Playing';
    els.nowPlayingMeta.textContent =
      'Upload a movie or add a video link below, then click Stream Now or use /play in Discord.';
    els.playStateBadge.textContent = 'Idle';
    els.playStateBadge.className = 'badge badge-muted';
    els.playPauseBtn.textContent = 'Play';
    els.playPauseBtn.disabled = true;
    els.nextBtn.disabled = true;
    els.stopBtn.disabled = true;
    els.syncBtn.disabled = true;
  }

  els.vcVolumeSlider.value = String(state.volume ?? 0.8);

  syncVideoElement(state);
  renderMediaList();
  renderQueue();
}

// --- Global Actions for Inline Buttons ---
window.playMedia = async (id) => {
  try {
    await apiFetch('/api/player/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    showToast('Started streaming!');
  } catch (err) {
    showToast(err.message);
  }
};

window.queueMedia = async (id) => {
  try {
    const res = await apiFetch('/api/player/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    showToast(res.startedImmediately ? 'Started streaming!' : 'Added to queue!');
  } catch (err) {
    showToast(err.message);
  }
};

window.deleteMediaItem = async (id) => {
  try {
    await apiFetch(`/api/media/${id}`, { method: 'DELETE' });
    showToast('Deleted from library');
  } catch (err) {
    showToast(err.message);
  }
};

window.removeQueueItem = async (index) => {
  try {
    await apiFetch(`/api/player/queue/${index}`, { method: 'DELETE' });
  } catch (err) {
    showToast(err.message);
  }
};

// --- Event Listeners ---
els.guildSelect.addEventListener('change', renderVoiceChannelsForGuild);
els.refreshVcBtn.addEventListener('click', refreshVoiceChannels);

els.joinVcBtn.addEventListener('click', async () => {
  const val = els.vcSelect.value;
  if (!val) {
    showToast('Select a Voice Channel first');
    return;
  }
  const [guildId, channelId] = val.split('|');
  try {
    await apiFetch('/api/discord/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guildId, channelId }),
    });
    showToast('Bot joined Voice Channel!');
  } catch (err) {
    showToast(err.message);
  }
});

els.leaveVcBtn.addEventListener('click', async () => {
  await apiFetch('/api/discord/leave', { method: 'POST' });
  showToast('Bot left Voice Channel');
});

function emitPlayer(event, payload) {
  if (socket && socket.connected) {
    socket.emit(event, payload);
    return;
  }
  const restMap = {
    'player:pause': ['/api/player/pause', 'POST'],
    'player:resume': ['/api/player/resume', 'POST'],
    'player:next': ['/api/player/next', 'POST'],
    'player:stop': ['/api/player/stop', 'POST'],
    'player:seek': ['/api/player/seek', 'POST'],
  };
  const entry = restMap[event];
  if (entry) {
    apiFetch(entry[0], {
      method: entry[1],
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    })
      .then((res) => res.state && applyState(res.state))
      .catch((err) => showToast(err.message));
  }
}

els.playPauseBtn.addEventListener('click', () => {
  if (!currentState?.currentMedia) return;
  emitPlayer(currentState.isPlaying ? 'player:pause' : 'player:resume');
});

els.nextBtn.addEventListener('click', () => emitPlayer('player:next'));
els.stopBtn.addEventListener('click', () => emitPlayer('player:stop'));

els.syncBtn.addEventListener('click', async () => {
  const state = await apiFetch('/api/state');
  applyState(state);
  showToast('Synced with server!');
});

els.vcAudioModeToggle.addEventListener('change', () => {
  els.watchVideo.muted = els.vcAudioModeToggle.checked;
});

els.vcVolumeSlider.addEventListener('input', async () => {
  await apiFetch('/api/player/volume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ volume: Number(els.vcVolumeSlider.value) }),
  });
});

// Sync native video element controls (seek, play, pause) back to server
els.watchVideo.addEventListener('seeked', () => {
  if (suppressVideoEvents || !currentState?.currentMedia) return;
  emitPlayer('player:seek', { seconds: els.watchVideo.currentTime });
});

els.watchVideo.addEventListener('pause', () => {
  if (suppressVideoEvents || !currentState?.currentMedia) return;
  if (currentState.isPlaying) {
    emitPlayer('player:pause');
  }
});

els.watchVideo.addEventListener('play', () => {
  if (suppressVideoEvents || !currentState?.currentMedia) return;
  if (!currentState.isPlaying) {
    emitPlayer('player:resume');
  }
});

// Drag & Drop File Upload
els.dropZone.addEventListener('click', () => els.videoFileInput.click());

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});

els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('dragover');
});

els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  if (e.dataTransfer.files?.length) {
    selectedFile = e.dataTransfer.files[0];
    els.dropZoneText.innerHTML = `Selected: <strong>${escapeHtml(selectedFile.name)}</strong> (${formatBytes(selectedFile.size)})`;
  }
});

els.videoFileInput.addEventListener('change', () => {
  if (els.videoFileInput.files?.length) {
    selectedFile = els.videoFileInput.files[0];
    els.dropZoneText.innerHTML = `Selected: <strong>${escapeHtml(selectedFile.name)}</strong> (${formatBytes(selectedFile.size)})`;
  }
});

els.uploadForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedFile) {
    showToast('Please choose a video file to upload');
    return;
  }

  const file = selectedFile;
  const title = els.uploadTitle.value.trim();

  els.uploadProgressWrap.classList.remove('hidden');
  els.uploadSubmitBtn.disabled = true;

  const resetUploadUi = () => {
    els.uploadSubmitBtn.disabled = false;
    els.uploadProgressWrap.classList.add('hidden');
    els.uploadProgressFill.style.width = '0%';
  };

  // Use parallel 8 MB chunked upload (6 concurrent streams) for files > 8 MB to maximize throughput
  const CHUNK_SIZE = 8 * 1024 * 1024;
  if (file.size > CHUNK_SIZE) {
    try {
      const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
      const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const startedAt = Date.now();
      let completedBytes = 0;
      let nextChunk = 0;
      const concurrency = Math.min(6, totalChunks);

      const uploadWorker = async () => {
        while (nextChunk < totalChunks) {
          const idx = nextChunk;
          nextChunk += 1;
          const start = idx * CHUNK_SIZE;
          const end = Math.min(file.size, start + CHUNK_SIZE);
          const blob = file.slice(start, end);

          const fd = new FormData();
          fd.append('uploadId', uploadId);
          fd.append('chunkIndex', String(idx));
          fd.append('chunk', blob, file.name);

          await apiFetch('/api/media/upload-chunk', {
            method: 'POST',
            body: fd,
          });

          completedBytes += end - start;
          const pct = Math.min(99, Math.round((completedBytes / file.size) * 100));
          const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
          const speedMBs = (completedBytes / (1024 * 1024) / elapsedSec).toFixed(1);
          els.uploadProgressFill.style.width = `${pct}%`;
          els.uploadProgressText.textContent = `${pct}% (${speedMBs} MB/s)`;
        }
      };

      await Promise.all(Array.from({ length: concurrency }, uploadWorker));

      els.uploadProgressText.textContent = 'Finalizing...';
      await apiFetch('/api/media/upload-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          totalChunks,
          originalName: file.name,
          mimeType: file.type,
          title,
          size: file.size,
        }),
      });

      resetUploadUi();
      els.uploadTitle.value = '';
      els.videoFileInput.value = '';
      selectedFile = null;
      els.dropZoneText.innerHTML = 'Drag &amp; drop a movie/video here, or <strong>click to browse</strong>';
      showToast('Movie/Video uploaded!');
    } catch (err) {
      resetUploadUi();
      showToast(err.message || 'Upload failed');
    }
    return;
  }

  const formData = new FormData();
  formData.append('title', title);
  formData.append('video', file);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `${BACKEND_URL}/api/media/upload`);

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      els.uploadProgressFill.style.width = `${pct}%`;
      els.uploadProgressText.textContent = `${pct}%`;
    }
  };

  xhr.onload = () => {
    resetUploadUi();
    if (xhr.status >= 200 && xhr.status < 300) {
      els.uploadTitle.value = '';
      els.videoFileInput.value = '';
      selectedFile = null;
      els.dropZoneText.innerHTML = 'Drag &amp; drop a movie/video here, or <strong>click to browse</strong>';
      showToast('Movie/Video uploaded!');
    } else {
      const err = JSON.parse(xhr.responseText || '{}');
      showToast(err.error || 'Upload failed');
    }
  };

  xhr.onerror = () => {
    resetUploadUi();
    showToast('Upload error');
  };

  xhr.send(formData);
});

els.linkForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('linkSubmitBtn');
  if (btn) btn.disabled = true;
  try {
    await apiFetch('/api/media/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: els.linkTitle.value.trim(),
        url: els.linkUrl.value.trim(),
      }),
    });
    els.linkTitle.value = '';
    els.linkUrl.value = '';
    showToast('Video link added to library!');
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

els.searchInput.addEventListener('input', renderMediaList);

// --- Socket.IO Listeners ---
function bindSocketEvents(sock) {
  sock.on('state:sync', (state) => {
    applyState(state);
  });

  sock.on('media:updated', (items) => {
    mediaItems = items;
    renderMediaList();
  });
}

function connectSocket(backendUrl) {
  if (socket) {
    try {
      socket.disconnect();
    } catch {
      // ignore
    }
    socket = null;
  }

  const start = () => {
    if (typeof window.io === 'function') {
      socket = window.io(backendUrl);
      bindSocketEvents(socket);
    }
  };

  if (typeof window.io === 'function') {
    start();
    return;
  }

  const script = document.createElement('script');
  script.src = `${backendUrl}/socket.io/socket.io.js`;
  script.onload = start;
  script.onerror = () => {
    console.warn('Socket.IO script failed to load; using REST fallback.');
  };
  document.head.appendChild(script);
}

connectSocket(BACKEND_URL);
loadConfigAndChannels();
