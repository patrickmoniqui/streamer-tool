import { reportOverlayIssue } from './analytics';

export interface TwitchCheckInCommand {
  viewerName: string;
  locationQuery: string;
}

interface TwitchChatClientOptions {
  channel: string;
  onCheckIn: (command: TwitchCheckInCommand) => void;
  onReset?: (viewerName: string) => void;
  onStatus?: (status: string) => void;
  /** True once the channel is joined; false while disconnected/reconnecting. */
  onConnectionChange?: (connected: boolean) => void;
}

const TWITCH_CHAT_URL = 'wss://irc-ws.chat.twitch.tv:443';
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const KEEP_ALIVE_INTERVAL_MS = 60_000;
const IDLE_TIMEOUT_MS = 3 * 60_000;
const CHECKIN_PREFIX = '!checkin';
const RESET_COMMANDS = new Set(['!checkin reset', '!globe reset']);

function parseTags(rawTags: string): Map<string, string> {
  return new Map(
    rawTags.split(';').map((tag) => {
      const separatorIndex = tag.indexOf('=');

      if (separatorIndex === -1) {
        return [tag, ''];
      }

      return [tag.slice(0, separatorIndex), tag.slice(separatorIndex + 1)];
    }),
  );
}

function isBroadcaster(
  tags: Map<string, string>,
  login: string,
  channel: string,
): boolean {
  const badges = tags.get('badges')?.split(',') ?? [];
  return (
    login.toLowerCase() === channel ||
    badges.some((badge) => badge === 'broadcaster/1')
  );
}

function parsePrivMsg(
  rawMessage: string,
  channel: string,
): { checkIn?: TwitchCheckInCommand; resetViewerName?: string } | null {
  const match = rawMessage.match(/^@([^ ]+) :([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.+)$/);

  if (!match) {
    return null;
  }

  const [, rawTags, login, message] = match;
  const tags = parseTags(rawTags);
  const trimmedMessage = message.trim();
  const viewerName = tags.get('display-name')?.trim() || login;

  if (RESET_COMMANDS.has(trimmedMessage.toLowerCase())) {
    return isBroadcaster(tags, login, channel)
      ? { resetViewerName: viewerName }
      : null;
  }

  if (
    trimmedMessage.toLowerCase() !== CHECKIN_PREFIX &&
    !trimmedMessage.toLowerCase().startsWith(`${CHECKIN_PREFIX} `)
  ) {
    return null;
  }

  const locationQuery = trimmedMessage.slice(CHECKIN_PREFIX.length).trim();

  if (!locationQuery) {
    return null;
  }

  return {
    checkIn: {
      viewerName,
      locationQuery,
    },
  };
}

export function connectTwitchCheckInChat({
  channel,
  onCheckIn,
  onReset,
  onStatus,
  onConnectionChange,
}: TwitchChatClientOptions): () => void {
  const normalizedChannel = channel.trim().replace(/^#/, '').toLowerCase();

  if (!normalizedChannel) {
    onStatus?.('Add a Twitch channel to enable chat check-ins.');
    return () => undefined;
  }

  // Twitch closes chat sockets routinely (server restarts send RECONNECT,
  // network blips, long sessions). The overlay runs for hours in OBS, so it
  // must reconnect on its own instead of going silently deaf.
  let socket: WebSocket | null = null;
  let stopped = false;
  let joined = false;
  let attempt = 0;
  let reconnectTimeoutId: number | undefined;
  let keepAliveIntervalId: number | undefined;
  let lastMessageAt = Date.now();

  function setConnected(connected: boolean) {
    if (joined !== connected) {
      joined = connected;
      onConnectionChange?.(connected);
    }
  }

  function scheduleReconnect(reason: string) {
    if (stopped || reconnectTimeoutId !== undefined) {
      return;
    }

    setConnected(false);
    const delayMs = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
    attempt += 1;
    onStatus?.(`${reason} Reconnecting in ${Math.round(delayMs / 1000)}s…`);
    console.warn(`[globe chat] ${reason} Reconnecting in ${delayMs}ms.`);
    reportOverlayIssue('chat-reconnect');

    reconnectTimeoutId = window.setTimeout(() => {
      reconnectTimeoutId = undefined;
      connect();
    }, delayMs);
  }

  function dropSocket() {
    if (!socket) {
      return;
    }

    const oldSocket = socket;
    socket = null;
    oldSocket.onopen = null;
    oldSocket.onmessage = null;
    oldSocket.onclose = null;
    oldSocket.onerror = null;

    try {
      oldSocket.close();
    } catch {
      // Already closed.
    }
  }

  function connect() {
    if (stopped) {
      return;
    }

    dropSocket();
    lastMessageAt = Date.now();

    let nextSocket: WebSocket;

    try {
      nextSocket = new WebSocket(TWITCH_CHAT_URL);
    } catch {
      scheduleReconnect('Unable to open Twitch chat.');
      return;
    }

    socket = nextSocket;

    nextSocket.onopen = () => {
      nextSocket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      nextSocket.send('PASS SCHMOOPIIE');
      nextSocket.send(`NICK justinfan${Math.floor(Math.random() * 100000)}`);
      nextSocket.send(`JOIN #${normalizedChannel}`);
    };

    nextSocket.onmessage = (event) => {
      lastMessageAt = Date.now();
      const messages = String(event.data).split('\r\n').filter(Boolean);

      for (const message of messages) {
        if (message.startsWith('PING')) {
          nextSocket.send('PONG :tmi.twitch.tv');
          continue;
        }

        // 366 = end of NAMES, sent once the JOIN has gone through.
        if (/^:[^ ]+ 366 /.test(message)) {
          attempt = 0;
          setConnected(true);
          onStatus?.(`Listening to #${normalizedChannel}`);
          continue;
        }

        // Twitch is about to restart this server: move before it drops us.
        if (/^(@[^ ]+ )?:tmi\.twitch\.tv RECONNECT/.test(message)) {
          dropSocket();
          attempt = 0;
          scheduleReconnect('Twitch asked chat to reconnect.');
          return;
        }

        const command = parsePrivMsg(message, normalizedChannel);

        if (command?.checkIn) {
          onCheckIn(command.checkIn);
        }

        if (command?.resetViewerName) {
          onReset?.(command.resetViewerName);
        }
      }
    };

    nextSocket.onclose = () => {
      if (socket === nextSocket) {
        socket = null;
        scheduleReconnect('Twitch chat disconnected.');
      }
    };

    nextSocket.onerror = () => {
      // A close event always follows; reconnect is handled there.
      onStatus?.('Unable to connect to Twitch chat.');
    };
  }

  // Half-open sockets (sleeping PC, dropped Wi-Fi) never fire `close`. Ping
  // Twitch regularly; if nothing at all comes back for too long, start over.
  keepAliveIntervalId = window.setInterval(() => {
    if (stopped || !socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    if (Date.now() - lastMessageAt > IDLE_TIMEOUT_MS) {
      dropSocket();
      scheduleReconnect('Twitch chat went silent.');
      return;
    }

    try {
      socket.send('PING :tmi.twitch.tv');
    } catch {
      // The close handler will reconnect.
    }
  }, KEEP_ALIVE_INTERVAL_MS);

  function handleOnline() {
    if (!joined && !stopped) {
      window.clearTimeout(reconnectTimeoutId);
      reconnectTimeoutId = undefined;
      attempt = 0;
      connect();
    }
  }

  window.addEventListener('online', handleOnline);
  connect();

  return () => {
    stopped = true;
    window.clearTimeout(reconnectTimeoutId);
    window.clearInterval(keepAliveIntervalId);
    window.removeEventListener('online', handleOnline);
    dropSocket();
  };
}
