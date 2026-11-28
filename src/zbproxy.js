import { Logger } from "./common/logger.js";
import { ConfigManager } from "./config/loader.js";
import { MinecraftOutbound } from "./protocol/minecraft/outbound.js";
import { PlainOutbound } from "./protocol/plain.js";
import { Router } from "./route/router.js";
import { Service } from "./service/service.js";

function createOutbound(logger, outboundConfig) {
  if (!outboundConfig) {
    throw new Error("invalid outbound config");
  }
  if (outboundConfig.Minecraft) {
    return new MinecraftOutbound(logger, outboundConfig);
  }
  return new PlainOutbound(logger, outboundConfig);
}

export class ZBProxyInstance {
  constructor(options = {}) {
    this.logger = options.logger || new Logger("debug");
    this.config = options.config || null;
    this.configManager = null;
    this.router = null;
    this.outboundMap = new Map();
    this.serviceMap = new Map();

    if (!this.config) {
      if (!options.configFilePath) {
        throw new Error("no config provided for ZBProxy");
      }
      this.configManager = new ConfigManager(
        options.configFilePath,
        this.logger,
        !options.disableReload
      );
      this.config = this.configManager.load();
      if (!options.disableReload) {
        this.configManager.setUpdateHandler((newConfig) => this.updateConfig(newConfig));
      }
    }

    if (this.config?.Log?.Level) {
      this.logger.setLevel(this.config.Log.Level);
    }
  }

  async start() {
    const startTime = Date.now();

    const outboundMap = new Map();
    for (const outboundConfig of this.config.Outbounds || []) {
      const outbound = createOutbound(this.logger, outboundConfig);
      outboundMap.set(outbound.name(), outbound);
    }
    this.outboundMap = outboundMap;

    this.router = new Router(this.logger);
    this.router.initialize({
      config: this.config.Router || {},
      outboundMap,
      lists: this.config.Lists || {},
    });

    for (const outbound of outboundMap.values()) {
      outbound.postInitialize(this.router, this.router);
    }

    this.serviceMap = new Map();
    for (const serviceConfig of this.config.Services || []) {
      const svc = new Service(this.logger, serviceConfig);
      svc.updateRouter(this.router);
      await svc.start();
      this.serviceMap.set(serviceConfig.Name, svc);
    }

    this.logger.info("ZBProxy started", { duration: `${Date.now() - startTime}ms` });
  }

  async reload() {
    if (!this.configManager) return false;
    return this.configManager.reload();
  }

  async updateConfig(newConfig) {
    this.config = newConfig;
    if (newConfig?.Log?.Level) {
      this.logger.setLevel(newConfig.Log.Level);
    }

    const newOutboundMap = new Map();
    const newlyCreated = [];
    for (const outboundConfig of newConfig.Outbounds || []) {
      const existing = this.outboundMap.get(outboundConfig.Name);
      if (existing) {
        existing.reload({
          config: outboundConfig,
          lists: newConfig.Lists || {},
          provider: this.router,
        });
        newOutboundMap.set(outboundConfig.Name, existing);
      } else {
        const created = createOutbound(this.logger, outboundConfig);
        newOutboundMap.set(outboundConfig.Name, created);
        newlyCreated.push(created);
      }
    }

    this.router.updateConfig({
      config: newConfig.Router || {},
      outboundMap: newOutboundMap,
      lists: newConfig.Lists || {},
    });

    for (const created of newlyCreated) {
      created.postInitialize(this.router, this.router);
    }

    const newServiceMap = new Map();
    for (const [name, oldService] of this.serviceMap.entries()) {
      const stillExists = (newConfig.Services || []).some((s) => s.Name === name);
      if (!stillExists) {
        await oldService.close();
      }
    }

    for (const serviceConfig of newConfig.Services || []) {
      const existing = this.serviceMap.get(serviceConfig.Name);
      if (existing) {
        await existing.reload(serviceConfig);
        newServiceMap.set(serviceConfig.Name, existing);
      } else {
        const svc = new Service(this.logger, serviceConfig);
        svc.updateRouter(this.router);
        await svc.start();
        newServiceMap.set(serviceConfig.Name, svc);
      }
    }

    this.outboundMap = newOutboundMap;
    this.serviceMap = newServiceMap;
  }

  async stop() {
    if (this.configManager) {
      this.configManager.close();
    }
    for (const svc of this.serviceMap.values()) {
      await svc.close();
    }
    this.serviceMap.clear();
  }
}
