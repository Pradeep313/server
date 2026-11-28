import {
  BOOLEAN_TRUE,
  BufferReader,
  INTENT_LOGIN,
  INTENT_STATUS,
  INTENT_TRANSFER,
  readVarIntFromConn,
} from "../../common/mcprotocol.js";

export class MinecraftMetadata {
  constructor() {
    this.protocolVersion = 0;
    this.playerName = "";
    this.originDestination = "";
    this.rewrittenDestination = "";
    this.fmlMarkup = "";
    this.originPort = 0;
    this.rewrittenPort = 0;
    this.uuid = Buffer.alloc(16);
    this.nextState = -1;
    this.sniffPosition = 0;
  }

  valid() {
    return this.nextState > 0;
  }

  isFML() {
    return this.originDestination.includes("\x00");
  }

  cleanOriginDestination() {
    const idx = this.originDestination.indexOf("\x00");
    if (idx === -1) return this.originDestination;
    this.fmlMarkup = this.originDestination.slice(idx + 1);
    return this.originDestination.slice(0, idx);
  }

  getFMLMarkup() {
    if (!this.fmlMarkup) {
      const idx = this.originDestination.indexOf("\x00");
      if (idx !== -1) {
        this.fmlMarkup = this.originDestination.slice(idx + 1);
      }
    }
    return this.fmlMarkup;
  }
}

export async function sniffClientHandshake(conn, metadata) {
  if (!metadata.minecraft) {
    metadata.minecraft = new MinecraftMetadata();
  }

  const { value: packetSize } = await readVarIntFromConn(conn, 10000);
  if (packetSize <= 0 || packetSize > 264) {
    throw new Error("bad Minecraft handshake packet");
  }

  const packetContent = await conn.peek(packetSize, 10000);
  const reader = new BufferReader(packetContent);

  const packetId = reader.readByte();
  if (packetId !== 0) {
    throw new Error("bad Minecraft handshake packet");
  }

  const protocolVersion = reader.readVarInt();
  if (protocolVersion <= 0) {
    throw new Error("bad Minecraft handshake packet");
  }
  metadata.minecraft.protocolVersion = protocolVersion;

  const originDestination = reader.readString();
  if (!originDestination) {
    throw new Error("bad Minecraft handshake packet");
  }
  metadata.minecraft.originDestination = originDestination;

  const originPort = reader.readUInt16BE();
  if (originPort === 0) {
    throw new Error("bad Minecraft handshake packet");
  }
  metadata.minecraft.originPort = originPort;

  const intent = reader.readByte();
  if (intent !== INTENT_STATUS && intent !== INTENT_LOGIN && intent !== INTENT_TRANSFER) {
    throw new Error("bad Minecraft handshake packet");
  }
  metadata.minecraft.nextState = intent;
  metadata.minecraft.sniffPosition = conn.currentPosition();

  if (intent === INTENT_STATUS) {
    // Peek status request packet (2 bytes: 0x01 0x00)
    await conn.peek(2, 10000);
  } else {
    // Login Start or Transfer
    const { value: loginPacketSize } = await readVarIntFromConn(conn, 10000);
    if (loginPacketSize <= 0 || loginPacketSize > 4096) {
      throw new Error("bad Minecraft login packet");
    }
    const loginContent = await conn.peek(loginPacketSize, 10000);
    const loginReader = new BufferReader(loginContent);

    const loginPacketId = loginReader.readByte();
    if (loginPacketId !== 0) {
      throw new Error("bad Minecraft handshake packet");
    }

    metadata.minecraft.playerName = loginReader.readString(16);

    if (protocolVersion >= 764) {
      // 1.20.2+
      if (loginReader.remaining() === 16) {
        loginReader.readBytes(16).copy(metadata.minecraft.uuid);
      }
    } else if (protocolVersion >= 761) {
      // 1.19.3 - 1.20.1
      const hasUUID = loginReader.readByte();
      if (hasUUID === BOOLEAN_TRUE && loginReader.remaining() >= 16) {
        loginReader.readBytes(16).copy(metadata.minecraft.uuid);
      }
    } else if (protocolVersion >= 759) {
      // 1.19 - 1.19.2
      const hasSigData = loginReader.readByte();
      if (hasSigData === BOOLEAN_TRUE) {
        loginReader.advance(8); // timestamp
        const pubKeyLen = loginReader.readVarInt();
        loginReader.advance(pubKeyLen);
        const sigLen = loginReader.readVarInt();
        loginReader.advance(sigLen);
      }
      if (loginReader.remaining() > 0) {
        const hasUUID = loginReader.readByte();
        if (hasUUID === BOOLEAN_TRUE && loginReader.remaining() >= 16) {
          loginReader.readBytes(16).copy(metadata.minecraft.uuid);
        }
      }
    }
  }
}
