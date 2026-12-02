# Aura Clips — Discord VC Streamer & Synced Watch Party

Upload movies and video links on a sleek web dashboard, stream their audio directly into a Discord Voice Channel, and watch the video together in real-time sync on the Watch Party player.

## Features
- **Web Upload & Link Portal**: Drag-and-drop movie/video uploads (MP4, MKV, WebM, MOV, AVI up to 5 GB) or save direct video/stream links.
- **Discord VC Audio Streaming**: Streams high-quality FFmpeg-transcoded audio into any Discord Voice Channel using `@discordjs/voice` and `ffmpeg-static`.
- **Synced Watch Party Player**: Everyone in the VC can open the web player to watch the video in sync (Play, Pause, Seek, Skip, and "Mute Local Video" mode so you don't hear double audio).
- **Discord Slash Commands**:
  - `/join` — Bot joins your current Voice Channel
  - `/leave` — Bot leaves the Voice Channel
  - `/list` — Lists all uploaded movies and saved links
  - `/play <title>` — Streams a movie/video from the website (with autocomplete)
  - `/queue [title]` — View the queue or add a movie/video to it
  - `/pause` / `/resume` / `/skip` / `/stop` / `/watch`

## Setup

1. **Create a Discord Bot**:
   - Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
   - Under **Bot**, copy your **Bot Token**.
   - Under **OAuth2 → URL Generator**, select `bot` and `applications.commands`, and grant **Connect**, **Speak**, **View Channels**, and **Send Messages** permissions. Invite the bot to your server.
2. **Configure `.env`**:
   - Copy `.env.example` to `.env` and fill in:
     ```env
     DISCORD_TOKEN=your_bot_token
     DISCORD_CLIENT_ID=your_application_client_id
     DISCORD_GUILD_ID=optional_guild_id_for_instant_slash_commands
     PORT=3000
     PUBLIC_URL=http://localhost:3000
     ```
3. **Start Aura Clips**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000` in your browser!
