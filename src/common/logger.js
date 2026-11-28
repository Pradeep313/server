import { randomInt } from "node:crypto";

export const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  fgBlack: "\x1b[30m",
  fgRed: "\x1b[31m",
  fgGreen: "\x1b[32m",
  fgYellow: "\x1b[33m",
  fgBlue: "\x1b[34m",
  fgMagenta: "\x1b[35m",
  fgCyan: "\x1b[36m",
  fgWhite: "\x1b[37m",
  fgHiBlack: "\x1b[90m",
  fgHiRed: "\x1b[91m",
  fgHiGreen: "\x1b[92m",
  fgHiYellow: "\x1b[93m",
  fgHiBlue: "\x1b[94m",
  fgHiMagenta: "\x1b[95m",
  fgHiCyan: "\x1b[96m",
  fgHiWhite: "\x1b[97m",
};

const ID_COLOR_LIST = [
  COLORS.fgHiRed,
  COLORS.fgHiGreen,
  COLORS.fgHiYellow,
  COLORS.fgHiBlue,
  COLORS.fgHiMagenta,
  COLORS.fgHiCyan,
];

export const LOG_LEVELS = {
  trace: 1,
  debug: 2,
  info: 3,
  warn: 4,
  error: 5,
  fatal: 6,
  panic: 7,
};

const LEVEL_TAGS = {
  trace: `${COLORS.fgHiBlack}TRC${COLORS.reset}`,
  debug: `${COLORS.fgHiBlue}DBG${COLORS.reset}`,
  info: `${COLORS.fgHiGreen}INF${COLORS.reset}`,
  warn: `${COLORS.fgHiYellow}WRN${COLORS.reset}`,
  error: `${COLORS.fgHiRed}ERR${COLORS.reset}`,
  fatal: `${COLORS.fgRed}${COLORS.bold}FTL${COLORS.reset}`,
  panic: `${COLORS.fgRed}${COLORS.bold}PNC${COLORS.reset}`,
};

export function colorize(color, text) {
  return `${color}${text}${COLORS.reset}`;
}

export function generateConnectionId() {
  const id = randomInt(1, 0x7fffffff);
  const color = ID_COLOR_LIST[randomInt(0, ID_COLOR_LIST.length)];
  return colorize(color, `[${id}]`);
}

function formatTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatFields(fields) {
  if (!fields || typeof fields !== "object") return "";
  const parts = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (value instanceof Error) {
      parts.push(`${COLORS.fgCyan}${key}${COLORS.reset}=${COLORS.fgHiRed}${value.message}${COLORS.reset}`);
    } else {
      parts.push(`${COLORS.fgCyan}${key}${COLORS.reset}=${value}`);
    }
  }
  return parts.length > 0 ? " " + parts.join(" ") : "";
}

export class Logger {
  constructor(level = "debug") {
    this.setLevel(level);
  }

  setLevel(level) {
    const normalized = String(level || "debug").toLowerCase();
    if (!(normalized in LOG_LEVELS)) {
      throw new Error(`unknown log level: ${level}`);
    }
    this.levelName = normalized;
    this.level = LOG_LEVELS[normalized];
  }

  log(levelName, msg, fields) {
    const lvl = LOG_LEVELS[levelName] ?? LOG_LEVELS.info;
    if (lvl < this.level) return;
    const time = `${COLORS.fgHiBlack}${formatTime()}${COLORS.reset}`;
    const tag = LEVEL_TAGS[levelName] || levelName.toUpperCase();
    const extra = formatFields(fields);
    const line = `${time} ${tag} ${msg}${extra}`;
    if (lvl >= LOG_LEVELS.error) {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  trace(msg, fields) {
    this.log("trace", msg, fields);
  }

  debug(msg, fields) {
    this.log("debug", msg, fields);
  }

  info(msg, fields) {
    this.log("info", msg, fields);
  }

  warn(msg, fields) {
    this.log("warn", msg, fields);
  }

  error(msg, fields) {
    this.log("error", msg, fields);
  }

  fatal(msg, fields) {
    this.log("fatal", msg, fields);
  }
}
