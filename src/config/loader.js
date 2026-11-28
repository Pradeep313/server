import fs from "node:fs";
import path from "node:path";

export function createDefaultHypixelConfig(listenPort = 25565) {
  return {
    Log: {
      Level: "debug",
    },
    Services: [
      {
        Name: "Hypixel-in",
        Listen: listenPort,
      },
    ],
    Router: {
      Rules: [
        {
          Type: "always",
          Sniff: ["minecraft"],
        },
        {
          Type: "ServiceName",
          Parameter: "Hypixel-in",
          Rewrite: {
            Minecraft: {
              Hostname: "mc.hypixel.net",
              Port: 25565,
            },
          },
          Outbound: "Hypixel-out",
        },
      ],
      DefaultOutbound: "RESET",
    },
    Outbounds: [
      {
        Name: "Hypixel-out",
        TargetAddress: "mc.hypixel.net",
        TargetPort: 25565,
        Minecraft: {
          OnlineCount: {
            Max: 20,
            Online: -1,
            EnableMaxLimit: false,
          },
          MotdFavicon: "{DEFAULT_MOTD}",
          MotdDescription: "§d{NAME}§e, provided by §a§o{INFO}§r\n§c§lProxy for §6§n{HOST}:{PORT}§r",
        },
      },
    ],
    Lists: {},
  };
}

function applyPterodactylPortOverride(config, logger) {
  const rawEnvPort = process.env.SERVER_PORT || process.env.PORT;
  if (!rawEnvPort || process.env.USE_ENV_PORT === "false") return;
  const envPort = Number(rawEnvPort);
  if (!Number.isInteger(envPort) || envPort <= 0 || envPort > 65535) return;

  if (!Array.isArray(config.Services) || config.Services.length !== 1) return;

  const service = config.Services[0];
  const isPterodactylEnv = Boolean(process.env.SERVER_PORT);
  const forceEnvPort = process.env.FORCE_ENV_PORT === "true";
  const isDefaultPort = service.Listen === 25565 || !service.Listen;

  if ((isPterodactylEnv || forceEnvPort || isDefaultPort) && service.Listen !== envPort) {
    logger?.info(
      `Using Pterodactyl/environment port ${envPort} for service "${service.Name}" (was ${service.Listen || "unset"}; set USE_ENV_PORT=false to force ZBProxy.json Listen port)`
    );
    service.Listen = envPort;
  }
}

export class ConfigManager {
  constructor(filePath, logger, watch = true) {
    this.filePath = path.resolve(filePath);
    this.logger = logger;
    this.watch = watch;
    this.watcher = null;
    this.debounceTimer = null;
    this.reloading = false;
    this.updateHandler = null;
    this.data = null;
  }

  setUpdateHandler(handler) {
    this.updateHandler = handler;
  }

  load() {
    let rawText;
    try {
      rawText = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") {
        this.logger.warn("Config file does not exist, generating a new Hypixel config...");
        const envPort = Number(process.env.SERVER_PORT || process.env.PORT);
        const initialPort =
          Number.isInteger(envPort) && envPort > 0 && envPort <= 65535 ? envPort : 25565;
        const defaultCfg = createDefaultHypixelConfig(initialPort);
        fs.writeFileSync(this.filePath, JSON.stringify(defaultCfg, null, 4) + "\n", "utf8");
        this.data = defaultCfg;
        this._startWatcher();
        return this.data;
      }
      throw new Error(`load config: ${err.message}`);
    }

    const parsed = JSON.parse(rawText);
    applyPterodactylPortOverride(parsed, this.logger);
    this.data = parsed;
    this._startWatcher();
    return this.data;
  }

  _startWatcher() {
    if (!this.watch || this.watcher) return;
    try {
      this.watcher = fs.watch(this.filePath, () => {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.reload();
        }, 150);
      });
      this.watcher.on("error", (err) => {
        this.logger.debug("Error when listening reload events", { err });
      });
    } catch (err) {
      this.logger.warn("Failed to watch config file for hot reload", { err });
    }
  }

  async reload() {
    if (this.reloading) return false;
    this.reloading = true;
    const start = Date.now();
    try {
      const rawText = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(rawText);
      applyPterodactylPortOverride(parsed, this.logger);
      this.data = parsed;
      if (this.updateHandler) {
        await this.updateHandler(this.data);
      }
      this.logger.info("Config reloaded successfully", { duration: `${Date.now() - start}ms` });
      return true;
    } catch (err) {
      this.logger.error("Error when loading content from file", { err });
      return false;
    } finally {
      this.reloading = false;
    }
  }

  close() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}
