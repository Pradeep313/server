export const INTENT_STATUS = 1;
export const INTENT_LOGIN = 2;
export const INTENT_TRANSFER = 3;

export const MAX_VARINT_LEN = 5;
export const BOOLEAN_TRUE = 0x01;
export const BOOLEAN_FALSE = 0x00;

export const MC_COLORS = {
  black: "black",
  dark_blue: "dark_blue",
  dark_green: "dark_green",
  dark_aqua: "dark_aqua",
  dark_red: "dark_red",
  dark_purple: "dark_purple",
  gold: "gold",
  gray: "gray",
  dark_gray: "dark_gray",
  blue: "blue",
  green: "green",
  aqua: "aqua",
  red: "red",
  light_purple: "light_purple",
  yellow: "yellow",
  white: "white",
};

export function varIntLen(n) {
  const num = n >>> 0;
  if ((num & 0xffffff80) === 0) return 1;
  if ((num & 0xffffc000) === 0) return 2;
  if ((num & 0xffe00000) === 0) return 3;
  if ((num & 0xf0000000) === 0) return 4;
  return 5;
}

export function encodeVarInt(value) {
  const out = [];
  let num = value >>> 0;
  do {
    let temp = num & 0x7f;
    num >>>= 7;
    if (num !== 0) {
      temp |= 0x80;
    }
    out.push(temp);
  } while (num !== 0);
  return Buffer.from(out);
}

export async function readVarIntFromConn(conn, timeoutMs = 10000) {
  let value = 0;
  let bytesRead = 0;
  while (true) {
    if (bytesRead >= MAX_VARINT_LEN) {
      throw new Error("VarInt is too big");
    }
    const byte = await conn.readByte(timeoutMs);
    value |= (byte & 0x7f) << (7 * bytesRead);
    bytesRead++;
    if ((byte & 0x80) === 0) {
      break;
    }
  }
  return { value: value | 0, bytesRead };
}

export class BufferReader {
  constructor(buf) {
    this.buf = buf;
    this.offset = 0;
  }

  remaining() {
    return this.buf.length - this.offset;
  }

  rest() {
    return this.buf.subarray(this.offset);
  }

  advance(n) {
    if (this.offset + n > this.buf.length) {
      throw new Error("EOF");
    }
    this.offset += n;
  }

  readByte() {
    if (this.offset >= this.buf.length) {
      throw new Error("EOF");
    }
    return this.buf[this.offset++];
  }

  readBytes(n) {
    if (this.offset + n > this.buf.length) {
      throw new Error("EOF");
    }
    const slice = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }

  readUInt16BE() {
    const slice = this.readBytes(2);
    return slice.readUInt16BE(0);
  }

  readVarInt() {
    let value = 0;
    let position = 0;
    while (true) {
      if (position >= MAX_VARINT_LEN) {
        throw new Error("VarInt is too big");
      }
      const byte = this.readByte();
      value |= (byte & 0x7f) << (7 * position);
      position++;
      if ((byte & 0x80) === 0) {
        return value | 0;
      }
    }
  }

  readString(maxLength = 0x7fffffff) {
    const len = this.readVarInt();
    if (len > maxLength) {
      throw new Error("limit exceeded");
    }
    if (len <= 0) {
      throw new Error("bad string length: zero or negative");
    }
    const bytes = this.readBytes(len);
    return bytes.toString("utf8");
  }
}

export function encodeMCString(str) {
  const strBuf = Buffer.from(str, "utf8");
  return Buffer.concat([encodeVarInt(strBuf.length), strBuf]);
}

export function buildMCPacket(packetId, payloadBuffers = []) {
  const idBuf = encodeVarInt(packetId);
  const body = Buffer.concat([idBuf, ...payloadBuffers]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}
