require('dotenv').config();

const { createServer } = require('./server');
const { createBot } = require('./bot');

async function main() {
  const port = Number(process.env.PORT) || 3000;
  const publicUrl = (
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${port}`
  ).replace(/\/+$/, '');
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.DISCORD_CLIENT_ID;
  const guildId = process.env.DISCORD_GUILD_ID;

  const botController = createBot({
    token,
    clientId,
    guildId,
    publicUrl,
  });

  const webServer = createServer({
    port,
    publicUrl,
    botController,
  });

  await webServer.start();

  try {
    await botController.start();
  } catch (err) {
    console.error('[Main] Failed to start Discord bot:', err.message);
    console.warn('[Main] Website will remain online. Check your DISCORD_TOKEN in .env.');
  }
}

main().catch((err) => {
  console.error('[Main] Fatal error:', err);
  process.exit(1);
});
