import readline from "node:readline";
import { COLORS, colorize } from "./src/common/logger.js";
import { RUNTIME_INFO, VERSION } from "./src/version.js";
import { ZBProxyInstance } from "./src/zbproxy.js";

function printBanner() {
  const redBanner = [
    " ______  _____   _____   _____    _____  __    __ __    __",
    "|___  / |  _  \\ |  _  \\ |  _  \\  /  _  \\ \\ \\  / / \\ \\  / /",
    "   / /  | |_| | | |_| | | |_| |  | | | |  \\ \\/ /   \\ \\/ /",
  ].join("\n");

  const whiteBanner = [
    "  / /   |  _  { |  ___/ |  _  /  | | | |   }  {     \\  /",
    " / /__  | |_| | | |     | | \\ \\  | |_| |  / /\\ \\    / /",
    "/_____| |_____/ |_|     |_|  \\_\\ \\_____/ /_/  \\_\\  /_/",
  ].join("\n");

  console.log(`${colorize(COLORS.fgHiRed, redBanner)}\n${colorize(COLORS.fgHiWhite, whiteBanner)}`);
  console.log(colorize(COLORS.fgHiGreen, `Welcome to ZBProxy ${VERSION} (Node.js)!`));
  console.log(colorize(COLORS.fgHiBlack, `Runtime Information: ${RUNTIME_INFO}`));
}

// Public IP nikalne ka function
async function getPublicIP() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000); // 5 second timeout
    
    const response = await fetch("https://api.ipify.org?format=json", {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    
    const data = await response.json();
    return data.ip;
  } catch (error) {
    return "Unavailable";
  }
}

async function main() {
  printBanner();

  const publicIp = await getPublicIP();
  console.log(colorize(COLORS.fgHiCyan || COLORS.fgHiGreen, `Server Public IP: ${publicIp}`));

  const configPath = process.env.ZBPROXY_CONFIG || "ZBProxy.json";
  const instance = new ZBProxyInstance({
    configFilePath: configPath,
    disableReload: process.env.ZBPROXY_DISABLE_RELOAD === "true",
  });

  await instance.start();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    instance.logger.info(`Shutting down ZBProxy (${signal})...`);
    await instance.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGHUP", () => {
    instance.reload();
  });

  // Interactive console commands for Pterodactyl panel & local terminal
  if (process.stdin && !process.stdin.destroyed) {
    const rl = readline.createInterface({
      input: process.stdin,
      terminal: false,
    });
    rl.on("line", async (line) => {
      const cmd = line.trim().toLowerCase();
      if (!cmd) return;
      if (cmd === "reload") {
        instance.reload();
      } else if (cmd === "stop" || cmd === "exit" || cmd === "end") {
        shutdown("console");
      } else if (cmd === "ip") {
        const currentIp = await getPublicIP();
        instance.logger.info(`Server Public IP: ${currentIp}`);
      } else if (cmd === "status") {
        const services = [...instance.serviceMap.keys()].join(", ") || "none";
        const outbounds = [...instance.outboundMap.entries()]
          .map(([name, ob]) =>
            typeof ob.onlineCount === "number" ? `${name}(online=${ob.onlineCount})` : name
          )
          .join(", ");
        instance.logger.info(`Status | Services: [${services}] | Outbounds: [${outbounds}]`);
      } else {
        instance.logger.info("Available console commands: status, ip, reload, stop");
      }
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
