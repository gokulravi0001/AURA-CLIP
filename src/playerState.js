const EventEmitter = require('events');

class PlayerState extends EventEmitter {
  constructor() {
    super();
    this.currentMedia = null;
    this.queue = [];
    this.isPlaying = false;
    this.pausedAtSeconds = 0;
    this.startedAtMs = null;
    this.volume = 0.8;
    this.vc = {
      connected: false,
      guildId: null,
      guildName: null,
      channelId: null,
      channelName: null,
    };
    this.botReady = false;
    this.botTag = null;
  }

  getPositionSeconds() {
    if (!this.currentMedia) return 0;
    if (!this.isPlaying || this.startedAtMs === null) {
      return this.pausedAtSeconds;
    }
    return Math.max(0, (Date.now() - this.startedAtMs) / 1000);
  }

  getSnapshot() {
    return {
      currentMedia: this.currentMedia,
      queue: this.queue,
      isPlaying: this.isPlaying,
      positionSeconds: this.getPositionSeconds(),
      volume: this.volume,
      vc: { ...this.vc },
      botReady: this.botReady,
      botTag: this.botTag,
      serverTimeMs: Date.now(),
    };
  }

  setBotStatus({ ready, tag }) {
    this.botReady = Boolean(ready);
    this.botTag = tag || null;
    this.emit('stateChange', this.getSnapshot());
  }

  setVcStatus(vcInfo) {
    this.vc = {
      connected: Boolean(vcInfo && vcInfo.connected),
      guildId: vcInfo?.guildId || null,
      guildName: vcInfo?.guildName || null,
      channelId: vcInfo?.channelId || null,
      channelName: vcInfo?.channelName || null,
    };
    this.emit('stateChange', this.getSnapshot());
  }

  play(media, startAtSeconds = 0) {
    if (!media) return;
    const seekSec = Math.max(0, Number(startAtSeconds) || 0);
    this.currentMedia = media;
    this.isPlaying = true;
    this.pausedAtSeconds = seekSec;
    this.startedAtMs = Date.now() - seekSec * 1000;
    this.emit('play', { media, positionSeconds: seekSec });
    this.emit('stateChange', this.getSnapshot());
  }

  pause() {
    if (!this.currentMedia || !this.isPlaying) return;
    this.pausedAtSeconds = this.getPositionSeconds();
    this.isPlaying = false;
    this.startedAtMs = null;
    this.emit('pause', { positionSeconds: this.pausedAtSeconds });
    this.emit('stateChange', this.getSnapshot());
  }

  resume() {
    if (!this.currentMedia || this.isPlaying) return;
    this.isPlaying = true;
    this.startedAtMs = Date.now() - this.pausedAtSeconds * 1000;
    this.emit('resume', { positionSeconds: this.pausedAtSeconds });
    this.emit('stateChange', this.getSnapshot());
  }

  seek(seconds) {
    if (!this.currentMedia) return;
    const target = Math.max(0, Number(seconds) || 0);
    this.pausedAtSeconds = target;
    if (this.isPlaying) {
      this.startedAtMs = Date.now() - target * 1000;
    }
    this.emit('seek', { media: this.currentMedia, positionSeconds: target, isPlaying: this.isPlaying });
    this.emit('stateChange', this.getSnapshot());
  }

  stop() {
    this.currentMedia = null;
    this.isPlaying = false;
    this.pausedAtSeconds = 0;
    this.startedAtMs = null;
    this.emit('stop');
    this.emit('stateChange', this.getSnapshot());
  }

  setVolume(vol) {
    const clamped = Math.min(1, Math.max(0, Number(vol)));
    if (Number.isNaN(clamped)) return;
    this.volume = clamped;
    this.emit('volume', { volume: clamped });
    this.emit('stateChange', this.getSnapshot());
  }

  enqueue(media) {
    if (!media) return;
    if (!this.currentMedia) {
      this.play(media, 0);
      return { startedImmediately: true };
    }
    this.queue.push(media);
    this.emit('stateChange', this.getSnapshot());
    return { startedImmediately: false };
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.queue.length) return null;
    const [removed] = this.queue.splice(index, 1);
    this.emit('stateChange', this.getSnapshot());
    return removed;
  }

  next() {
    if (this.queue.length > 0) {
      const nextMedia = this.queue.shift();
      this.play(nextMedia, 0);
      return nextMedia;
    }
    this.stop();
    return null;
  }
}

module.exports = new PlayerState();
