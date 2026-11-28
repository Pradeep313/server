import net from "node:net";
import { ACCESS_DEFAULT_MODE, checkAccess } from "../common/access.js";
import { CachedConn } from "../common/cachedConn.js";
import { normalizeIP } from "../common/ipMatcher.js";
import { generateConnectionId } from "../common/logger.js";
import { handleProxyProtocolInbound } from "../common/proxyprotocol.js";
import { MinecraftOutbound } from "../protocol/minecraft/outbound.js";
import { sniffClientHandshake } from "../protocol/minecraft/sniff.js";

export class Service {
  constructor(logger, config) {
    this.logger = logger;
    this.config = config;
    this.router = null;
    this.server = null;
    this.legacyOutbound = null;
    this.ipAccessLists = null;
  }

  updateRouter(router) {
    this.router = router;
  }

  async start() {
    if (this.config.Minecraft && this.config.TLSSniffing) {
      throw new Error("Minecraft and TLSSniffing are mutually exclusive in legacy mode");
    }

    if (this.config.Minecraft) {
      this.legacyOutbound = new MinecraftOutbound(this.logger, {
        Name: `legacy-${this.config.Name}`,
        TargetAddress: this.config.TargetAddress,
        TargetPort: this.config.TargetPort,
        Minecraft: this.config.Minecraft,
        SocketOptions: this.config.SocketOptions,
      });
      this.legacyOutbound.postInitialize(this.router, this.router);
    }

    if (this.config.IPAccess?.Mode && this.config.IPAccess.Mode !== ACCESS_DEFAULT_MODE) {
      this.ipAccessLists = this.router.findListsByTag(this.config.IPAccess.ListTags || []);
    } else {
      this.ipAccessLists = null;
    }

    const listenPort = Number(this.config.Listen);
    const listenHost = this.config.ListenHost || process.env.LISTEN_HOST || "0.0.0.0";

    this.server = net.createServer({ noDelay: true }, (socket) => {
      this._handleSocket(socket);
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(listenPort, listenHost);
    });

    this.logger.info(`Listening on ${listenHost}:${listenPort}`, { service: this.config.Name });
  }

  async _handleSocket(socket) {
    let ipString = normalizeIP(socket.remoteAddress || "");
    const remotePort = socket.remotePort || 0;

    if (this.ipAccessLists && !checkAccess(this.ipAccessLists, this.config.IPAccess.Mode, ipString)) {
      if (typeof socket.resetAndDestroy === "function") {
        socket.resetAndDestroy();
      } else {
        socket.destroy();
      }
      this.logger.warn("Rejected by access control", { service: this.config.Name, ip: ipString });
      return;
    }

    if (this.config.SocketOptions?.KeepAlive !== false) {
      socket.setKeepAlive(true, 15000);
    }

    const metadata = {
      connectionId: generateConnectionId(),
      serviceName: this.config.Name,
      destinationHostname: this.config.TargetAddress || "",
      destinationPort: this.config.TargetPort || 0,
      sourceIp: ipString,
      sourcePort: remotePort,
      minecraft: null,
    };

    const cachedConn = new CachedConn(socket);

    if (this.config.EnableProxyProtocol) {
      try {
        const changed = await handleProxyProtocolInbound(cachedConn, metadata);
        if (changed) {
          ipString = metadata.sourceIp;
        }
      } catch (err) {
        this.logger.warn("Error when reading PROXY protocol header", {
          id: metadata.connectionId,
          service: this.config.Name,
          ip: ipString,
          err,
        });
        cachedConn.destroy();
        return;
      }
    }

    this.logger.info("New inbound connection", {
      id: metadata.connectionId,
      service: this.config.Name,
      ip: ipString,
    });

    if (this.legacyOutbound) {
      try {
        await sniffClientHandshake(cachedConn, metadata);
        await this.legacyOutbound.injectConnection(cachedConn, metadata);
      } catch (err) {
        this.logger.info("Handling Minecraft connection", {
          id: metadata.connectionId,
          service: this.config.Name,
          player: metadata.minecraft?.playerName || "",
          err,
        });
      } finally {
        cachedConn.destroy();
        this.logger.info("Disconnected", {
          id: metadata.connectionId,
          service: this.config.Name,
          ip: ipString,
        });
      }
      return;
    }

    await this.router.handleConnection(cachedConn, metadata);
  }

  async reload(newConfig) {
    await this.close();
    this.config = newConfig;
    this.legacyOutbound = null;
    this.ipAccessLists = null;
    await this.start();
  }

  async close() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}
