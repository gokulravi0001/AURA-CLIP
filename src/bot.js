const { spawn } = require('child_process');
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  NoSubscriberBehavior,
  StreamType,
} = require('@discordjs/voice');
const ffmpegPath = require('ffmpeg-static');

const store = require('./store');
const playerState = require('./playerState');
const extractor = require('./extractor');

function buildSlashCommands() {
  return [
    new SlashCommandBuilder()
      .setName('join')
      .setDescription('Join your current Voice Channel'),
    new SlashCommandBuilder()
      .setName('leave')
      .setDescription('Leave the Voice Channel and stop streaming'),
    new SlashCommandBuilder()
      .setName('list')
      .setDescription('List all uploaded movies and video links from the Aura Clips website'),
    new SlashCommandBuilder()
      .setName('play')
      .setDescription('Stream a movie or video link from the website into your Voice Channel')
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Select or search a movie/video from the website library')
          .setRequired(true)
          .setAutocomplete(true)
      ),
    new SlashCommandBuilder()
      .setName('queue')
      .setDescription('Add a movie/video to the queue or view the current queue')
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Optional: movie/video to add to the queue')
          .setRequired(false)
          .setAutocomplete(true)
      ),
    new SlashCommandBuilder()
      .setName('pause')
      .setDescription('Pause the current stream (VC + Watch Party)'),
    new SlashCommandBuilder()
      .setName('resume')
      .setDescription('Resume the paused stream (VC + Watch Party)'),
    new SlashCommandBuilder()
      .setName('skip')
      .setDescription('Skip to the next movie/video in the queue'),
    new SlashCommandBuilder()
      .setName('stop')
      .setDescription('Stop streaming and clear the current playback'),
    new SlashCommandBuilder()
      .setName('watch')
      .setDescription('Get the synced Watch Party link for the current stream'),
  ].map((cmd) => cmd.toJSON());
}

function createBot({ token, clientId, guildId, publicUrl }) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const audioPlayer = createAudioPlayer({
    behaviors: {
      noSubscriber: NoSubscriberBehavior.Pause,
    },
  });

  let connection = null;
  let activeFfmpeg = null;
  let activeResource = null;
  let suppressIdleAdvance = false;

  function killFfmpeg() {
    if (activeFfmpeg) {
      try {
        activeFfmpeg.kill('SIGKILL');
      } catch {
        // ignore
      }
      activeFfmpeg = null;
    }
    activeResource = null;
  }

  async function startVcStream(media, positionSeconds = 0, autoPause = false) {
    if (!connection) return;
    if (!ffmpegPath) {
      console.error('[Bot] ffmpeg-static binary not found.');
      return;
    }

    let inputSource = media.type === 'upload' ? store.getLocalFilePath(media) : media.url;
    let httpHeaders = {};

    if (media.type === 'link') {
      try {
        const resolved = await extractor.resolveAudioUrl(media.url);
        if (resolved?.audioUrl) {
          inputSource = resolved.audioUrl;
          httpHeaders = resolved.httpHeaders || {};
        }
      } catch (err) {
        console.error('[Bot] Extractor failed for link:', err.message);
        return;
      }
    }

    if (!inputSource) {
      console.error('[Bot] Invalid media source for:', media.title);
      return;
    }

    suppressIdleAdvance = true;
    killFfmpeg();

    const args = [];
    if (media.type === 'link') {
      const headerLines = Object.entries(httpHeaders)
        .filter(([k, v]) => k && v && k.toLowerCase() !== 'host')
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n');
      if (headerLines) {
        args.push('-headers', `${headerLines}\r\n`);
      }
      args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    }
    if (positionSeconds > 0.5) {
      args.push('-ss', String(positionSeconds.toFixed(2)));
    }
    args.push(
      '-i',
      inputSource,
      '-vn',
      '-analyzeduration',
      '0',
      '-loglevel',
      'error',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1'
    );

    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    activeFfmpeg = proc;

    proc.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.warn('[FFmpeg]', msg);
    });

    proc.on('error', (err) => {
      console.error('[FFmpeg] Process error:', err.message);
    });

    const resource = createAudioResource(proc.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });
    resource.volume.setVolume(playerState.volume);
    activeResource = resource;

    audioPlayer.play(resource);
    if (autoPause) {
      audioPlayer.pause();
    }

    setTimeout(() => {
      suppressIdleAdvance = false;
    }, 300);
  }

  // Sync VC audio with shared playerState
  playerState.on('play', ({ media, positionSeconds }) => {
    startVcStream(media, positionSeconds, false);
  });

  playerState.on('seek', ({ media, positionSeconds, isPlaying }) => {
    startVcStream(media, positionSeconds, !isPlaying);
  });

  playerState.on('pause', () => {
    audioPlayer.pause();
  });

  playerState.on('resume', () => {
    if (activeResource) {
      audioPlayer.unpause();
    } else if (playerState.currentMedia && connection) {
      startVcStream(playerState.currentMedia, playerState.getPositionSeconds(), false);
    }
  });

  playerState.on('stop', () => {
    suppressIdleAdvance = true;
    killFfmpeg();
    audioPlayer.stop(true);
    setTimeout(() => {
      suppressIdleAdvance = false;
    }, 200);
  });

  playerState.on('volume', ({ volume }) => {
    if (activeResource?.volume) {
      activeResource.volume.setVolume(volume);
    }
  });

  audioPlayer.on(AudioPlayerStatus.Idle, () => {
    if (suppressIdleAdvance) return;
    if (playerState.isPlaying && playerState.currentMedia) {
      killFfmpeg();
      playerState.next();
    }
  });

  audioPlayer.on('error', (err) => {
    console.error('[AudioPlayer] Error:', err.message);
    killFfmpeg();
  });

  async function joinVoiceChannelById(guildId, channelId) {
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) {
      throw new Error('Target channel is not a Voice Channel');
    }

    if (connection) {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
      connection = null;
    }

    const conn = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
    });

    conn.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5_000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        leaveVoiceChannel();
      }
    });

    await entersState(conn, VoiceConnectionStatus.Ready, 15_000);
    conn.subscribe(audioPlayer);
    connection = conn;

    const vcInfo = {
      connected: true,
      guildId: guild.id,
      guildName: guild.name,
      channelId: channel.id,
      channelName: channel.name,
    };
    playerState.setVcStatus(vcInfo);

    // If something is already playing in the Watch Party, sync VC audio immediately
    if (playerState.currentMedia && playerState.isPlaying) {
      startVcStream(playerState.currentMedia, playerState.getPositionSeconds(), false);
    }

    return vcInfo;
  }

  function leaveVoiceChannel() {
    suppressIdleAdvance = true;
    killFfmpeg();
    audioPlayer.stop(true);
    if (connection) {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
      connection = null;
    }
    playerState.setVcStatus({ connected: false });
    setTimeout(() => {
      suppressIdleAdvance = false;
    }, 200);
  }

  function listVoiceChannels() {
    if (!client.isReady()) return [];
    const result = [];
    for (const guild of client.guilds.cache.values()) {
      for (const channel of guild.channels.cache.values()) {
        if (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) {
          result.push({
            guildId: guild.id,
            guildName: guild.name,
            channelId: channel.id,
            channelName: channel.name,
            memberCount: channel.members?.size || 0,
          });
        }
      }
    }
    return result;
  }

  function buildWatchComponents() {
    try {
      const url = new URL(publicUrl);
      if (['http:', 'https:'].includes(url.protocol)) {
        return [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setLabel('Open Synced Watch Party')
              .setStyle(ButtonStyle.Link)
              .setURL(publicUrl)
          ),
        ];
      }
    } catch {
      // ignore invalid URL
    }
    return [];
  }

  async function registerCommands() {
    if (!token || !clientId) return;
    const rest = new REST({ version: '10' }).setToken(token);
    const commands = buildSlashCommands();

    try {
      if (guildId) {
        await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
        console.log(`[Bot] Registered ${commands.length} guild slash commands for guild ${guildId}`);
      } else {
        await rest.put(Routes.applicationCommands(clientId), { body: commands });
        console.log(`[Bot] Registered ${commands.length} global slash commands`);
      }
    } catch (err) {
      console.error('[Bot] Failed to register slash commands:', err.message);
    }
  }

  client.once('ready', async () => {
    console.log(`[Bot] Logged in as ${client.user.tag}`);
    playerState.setBotStatus({ ready: true, tag: client.user.tag });
    await registerCommands();
  });

  client.on('interactionCreate', async (interaction) => {
    if (interaction.isAutocomplete()) {
      const focused = interaction.options.getFocused();
      const matches = store.searchMedia(focused).slice(0, 25);
      await interaction.respond(
        matches.map((m) => ({
          name: `${m.type === 'upload' ? '🎬' : '🔗'} ${m.title}`.slice(0, 100),
          value: m.id,
        }))
      );
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const { commandName } = interaction;

    try {
      if (commandName === 'join') {
        const voiceChannel = interaction.member?.voice?.channel;
        if (!voiceChannel) {
          return interaction.reply({ content: 'Join a Voice Channel first, then run `/join`.', ephemeral: true });
        }
        await interaction.deferReply();
        const vcInfo = await joinVoiceChannelById(interaction.guildId, voiceChannel.id);
        return interaction.editReply(`Joined **${vcInfo.channelName}**! Ready to stream audio in VC.`);
      }

      if (commandName === 'leave') {
        leaveVoiceChannel();
        return interaction.reply('Left the Voice Channel and stopped VC audio.');
      }

      if (commandName === 'list') {
        const items = store.getAllMedia();
        if (items.length === 0) {
          return interaction.reply({
            content: `No movies or video links uploaded yet! Upload them on the website: ${publicUrl}`,
            components: buildWatchComponents(),
          });
        }
        const lines = items.slice(0, 15).map((item, i) => {
          const icon = item.type === 'upload' ? '🎬' : '🔗';
          return `**${i + 1}.** ${icon} **${item.title}**`;
        });
        const embed = new EmbedBuilder()
          .setTitle('Aura Clips Media Library')
          .setDescription(lines.join('\n'))
          .setFooter({ text: `Total items: ${items.length} • Use /play to stream` })
          .setColor(0x7c3aed);

        return interaction.reply({ embeds: [embed], components: buildWatchComponents() });
      }

      if (commandName === 'play') {
        const query = interaction.options.getString('title', true);
        const media = store.getMediaById(query) || store.searchMedia(query)[0];

        if (!media) {
          return interaction.reply({
            content: `Could not find "${query}" in the library. Upload it first at ${publicUrl}`,
            ephemeral: true,
          });
        }

        await interaction.deferReply();

        // Auto-join user's VC if not already connected
        const userVc = interaction.member?.voice?.channel;
        if (!connection && userVc) {
          await joinVoiceChannelById(interaction.guildId, userVc.id);
        } else if (!connection && !userVc) {
          return interaction.editReply('Join a Voice Channel first so I can stream the audio!');
        }

        playerState.play(media, 0);

        const embed = new EmbedBuilder()
          .setTitle(`Now Streaming: ${media.title}`)
          .setDescription(
            `Audio is streaming in **${playerState.vc.channelName || 'Voice Channel'}**.\nOpen the Watch Party to watch the synced video!`
          )
          .addFields(
            { name: 'Source', value: media.type === 'upload' ? 'Uploaded Movie/Video' : 'Video Link', inline: true },
            { name: 'Watch Party', value: publicUrl, inline: true }
          )
          .setColor(0x8b5cf6);

        return interaction.editReply({ embeds: [embed], components: buildWatchComponents() });
      }

      if (commandName === 'queue') {
        const query = interaction.options.getString('title');
        if (query) {
          const media = store.getMediaById(query) || store.searchMedia(query)[0];
          if (!media) {
            return interaction.reply({ content: `Could not find "${query}" in the library.`, ephemeral: true });
          }
          const userVc = interaction.member?.voice?.channel;
          if (!connection && userVc) {
            await joinVoiceChannelById(interaction.guildId, userVc.id);
          }
          const res = playerState.enqueue(media);
          if (res.startedImmediately) {
            return interaction.reply({
              content: `Started streaming **${media.title}**! Watch synced video: ${publicUrl}`,
              components: buildWatchComponents(),
            });
          }
          return interaction.reply(`Added **${media.title}** to the queue (position #${playerState.queue.length}).`);
        }

        const now = playerState.currentMedia ? `**Now Playing:** ${playerState.currentMedia.title}` : 'Nothing playing.';
        const upNext =
          playerState.queue.length > 0
            ? playerState.queue.map((m, idx) => `${idx + 1}. ${m.title}`).join('\n')
            : '_Queue is empty_';
        return interaction.reply(`${now}\n\n**Up Next:**\n${upNext}`);
      }

      if (commandName === 'pause') {
        playerState.pause();
        return interaction.reply('Paused the stream.');
      }

      if (commandName === 'resume') {
        playerState.resume();
        return interaction.reply('Resumed the stream.');
      }

      if (commandName === 'skip') {
        const next = playerState.next();
        if (next) {
          return interaction.reply({
            content: `Skipped to **${next.title}**!`,
            components: buildWatchComponents(),
          });
        }
        return interaction.reply('Queue ended — playback stopped.');
      }

      if (commandName === 'stop') {
        playerState.stop();
        return interaction.reply('Stopped playback.');
      }

      if (commandName === 'watch') {
        const current = playerState.currentMedia;
        const statusText = current
          ? `Currently streaming **${current.title}** (${playerState.isPlaying ? 'Playing' : 'Paused'}).`
          : 'Nothing is currently playing — pick a movie on the website to start!';
        return interaction.reply({
          content: `${statusText}\nWatch Party: ${publicUrl}`,
          components: buildWatchComponents(),
        });
      }
    } catch (err) {
      console.error(`[Bot] Command /${commandName} error:`, err);
      const msg = `Error: ${err.message || 'Something went wrong'}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(msg).catch(() => {});
      } else {
        await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
      }
    }
  });

  return {
    client,
    listVoiceChannels,
    joinVoiceChannelById,
    leaveVoiceChannel,
    start: async () => {
      if (!token || token === 'your_discord_bot_token_here') {
        console.warn('[Bot] DISCORD_TOKEN is not set in .env — running web portal in standalone mode.');
        return false;
      }
      await client.login(token);
      return true;
    },
  };
}

module.exports = { createBot };
