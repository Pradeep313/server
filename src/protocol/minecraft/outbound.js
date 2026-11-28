import { ACCESS_DEFAULT_MODE, AccessError, checkAccess } from "../../common/access.js";
import { relayBidirectional } from "../../common/cachedConn.js";
import { buildOutboundDialer } from "../../common/dialer.js";
import {
  INTENT_LOGIN,
  INTENT_STATUS,
  INTENT_TRANSFER,
  buildMCPacket,
  encodeMCString,
  encodeVarInt,
  readVarIntFromConn,
} from "../../common/mcprotocol.js";
import { generateKickMessage, generatePlayerNumberLimitExceededMessage } from "./kick.js";
import { generateMOTD, prepareMinecraftOutboundConfig } from "./motd.js";

const PING_MODE_DISCONNECT = "disconnect";
const PING_MODE_0MS = "0ms";

function buildHandshakePacket(protocolVersion, hostname, port, intent) {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  return buildMCPacket(0, [
    encodeVarInt(protocolVersion),
    encodeMCString(hostname),
    portBuf,
    Buffer.from([intent]),
  ]);
}

function writeAsync(socket, data) {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) {
      reject(new Error("socket destroyed"));
      return;
    }
    socket.write(data, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export class MinecraftOutbound {
  constructor(logger, config) {
    this.logger = logger;
    this.config = config;
    this.router = null;
    this.dialer = null;
    this.hostnameAccessLists = null;
    this.nameAccessLists = null;
    this.onlineCount = 0;
  }

  name() {
    return this.config?.Name || "";
  }

  postInitialize(router, provider) {
    const mc = this.config.Minecraft;
    if (mc.HostnameAccess && mc.HostnameAccess.Mode && mc.HostnameAccess.Mode !== ACCESS_DEFAULT_MODE) {
      this.hostnameAccessLists = provider.findListsByTag(mc.HostnameAccess.ListTags || []);
    } else {
      this.hostnameAccessLists = null;
    }

    if (mc.NameAccess && mc.NameAccess.Mode && mc.NameAccess.Mode !== ACCESS_DEFAULT_MODE) {
      this.nameAccessLists = provider.findListsByTag(mc.NameAccess.ListTags || []);
    } else {
      this.nameAccessLists = null;
    }

    prepareMinecraftOutboundConfig(this.config);
    this.dialer = buildOutboundDialer(this.config, provider);
    this.router = router;
  }

  reload(options) {
    this.config = options.config;
    this.hostnameAccessLists = null;
    this.nameAccessLists = null;
    this.postInitialize(this.router, options.provider);
  }

  async connectServer(metadata) {
    const host = metadata.destinationHostname || this.config.TargetAddress;
    const port = metadata.destinationPort || this.config.TargetPort;
    if (!host || !port) {
      throw new Error("missing target address or port for Minecraft outbound");
    }
    const dialMetadata = {
      ...metadata,
      srvServiceName: this.config.Minecraft.IgnoreSRVRedirect ? null : "minecraft",
    };
    return this.dialer(host, port, dialMetadata);
  }

  _resolveRewrittenHandshakeTarget(metadata) {
    const mcConfig = this.config.Minecraft;
    const mcMeta = metadata.minecraft;

    let hostname = mcMeta.rewrittenDestination;
    if (mcConfig.EnableHostnameRewrite) {
      hostname = mcConfig.RewrittenHostname || this.config.TargetAddress;
    } else if (!hostname) {
      hostname = mcMeta.cleanOriginDestination();
    }

    if (!mcConfig.IgnoreFMLSuffix && mcMeta.isFML()) {
      hostname += `\x00${mcMeta.getFMLMarkup()}`;
    }

    const port = mcMeta.rewrittenPort > 0 ? mcMeta.rewrittenPort : mcMeta.originPort;
    return { hostname, port };
  }

  async injectConnection(cachedConn, metadata) {
    const mcMeta = metadata.minecraft;
    if (!mcMeta) {
      throw new Error("require Minecraft metadata");
    }
    if (!mcMeta.valid()) {
      throw new Error("invalid Minecraft protocol");
    }

    const mcConfig = this.config.Minecraft;

    if (this.hostnameAccessLists && mcConfig.HostnameAccess?.Mode) {
      let hostnameClean = mcMeta.cleanOriginDestination();
      if (mcConfig.HostnameAccess.LowerCase) {
        hostnameClean = hostnameClean.toLowerCase();
      }
      if (!checkAccess(this.hostnameAccessLists, mcConfig.HostnameAccess.Mode, hostnameClean)) {
        cachedConn.destroy(true);
        throw new AccessError(
          `hostname ${mcConfig.HostnameAccess.Mode} mode, request=${encodeURIComponent(hostnameClean)}: interrupted by access control`
        );
      }
    }

    if (mcMeta.sniffPosition >= 0) {
      cachedConn.rewind(mcMeta.sniffPosition);
    }

    switch (mcMeta.nextState) {
      case INTENT_STATUS: {
        // Skip client's Status Request packet (2 bytes: 0x01 0x00)
        await cachedConn.peek(2, 10000);

        if (!mcConfig.MotdFavicon && !mcConfig.MotdDescription) {
          const remoteConn = await this.connectServer(metadata);
          const { hostname, port } = this._resolveRewrittenHandshakeTarget(metadata);
          const handshake = buildHandshakePacket(mcMeta.protocolVersion, hostname, port, INTENT_STATUS);
          const statusReq = Buffer.from([0x01, 0x00]);
          await relayBidirectional(remoteConn, cachedConn, [handshake, statusReq]);
          return;
        }

        const motdBuf = generateMOTD(mcMeta.protocolVersion, this.config, this.onlineCount);
        const statusResp = buildMCPacket(0, [encodeVarInt(motdBuf.length), motdBuf]);
        await writeAsync(cachedConn.socket, statusResp);

        if (mcConfig.PingMode === PING_MODE_DISCONNECT) {
          // Disconnect immediately after sending MOTD
        } else if (mcConfig.PingMode === PING_MODE_0MS) {
          const pingResp = buildMCPacket(1, [Buffer.alloc(8)]);
          await writeAsync(cachedConn.socket, pingResp);
        } else {
          try {
            const { value: pingLen } = await readVarIntFromConn(cachedConn, 5000);
            if (pingLen > 0 && pingLen <= 9) {
              const pingPayload = await cachedConn.peek(pingLen, 5000);
              const pingResp = Buffer.concat([encodeVarInt(pingLen), pingPayload]);
              await writeAsync(cachedConn.socket, pingResp);
            }
          } catch {
            // Client may close connection without sending Ping Request
          }
        }

        this.logger.info("Responded MOTD", {
          id: metadata.connectionId,
          outbound: this.config.Name,
        });
        cachedConn.end();
        return;
      }

      case INTENT_LOGIN: {
        if (this.nameAccessLists && mcConfig.NameAccess?.Mode) {
          let name = mcMeta.playerName;
          if (mcConfig.NameAccess.LowerCase) {
            name = name.toLowerCase();
          }
          if (!checkAccess(this.nameAccessLists, mcConfig.NameAccess.Mode, name)) {
            const kickJson = Buffer.from(
              JSON.stringify(generateKickMessage(this.config, mcMeta.playerName)),
              "utf8"
            );
            const kickPacket = buildMCPacket(0, [encodeVarInt(kickJson.length), kickJson]);
            await writeAsync(cachedConn.socket, kickPacket);
            this.logger.warn("Kicked by name access control", {
              id: metadata.connectionId,
              outbound: this.config.Name,
              player: mcMeta.playerName,
            });
            cachedConn.end();
            return;
          }
        }

        const maxOnline = mcConfig.OnlineCount?.Max ?? 20;
        if (mcConfig.OnlineCount?.EnableMaxLimit && maxOnline <= this.onlineCount) {
          const kickJson = Buffer.from(
            JSON.stringify(generatePlayerNumberLimitExceededMessage(this.config, mcMeta.playerName)),
            "utf8"
          );
          const kickPacket = buildMCPacket(0, [encodeVarInt(kickJson.length), kickJson]);
          await writeAsync(cachedConn.socket, kickPacket);
          this.logger.warn("Kicked by player number limiter", {
            id: metadata.connectionId,
            outbound: this.config.Name,
            player: mcMeta.playerName,
          });
          cachedConn.end();
          return;
        }

        const remoteConn = await this.connectServer(metadata);
        const { hostname, port } = this._resolveRewrittenHandshakeTarget(metadata);
        const handshake = buildHandshakePacket(mcMeta.protocolVersion, hostname, port, INTENT_LOGIN);

        this.logger.info("Created Minecraft connection", {
          id: metadata.connectionId,
          outbound: this.config.Name,
          player: mcMeta.playerName,
        });

        this.onlineCount += 1;
        try {
          await relayBidirectional(remoteConn, cachedConn, [handshake]);
        } finally {
          this.onlineCount -= 1;
        }
        return;
      }

      case INTENT_TRANSFER: {
        cachedConn.destroy(true);
        return;
      }

      default:
        throw new Error(`unknown intent: ${mcMeta.nextState}`);
    }
  }

  async dial() {
    throw new Error("injection required");
  }
}
