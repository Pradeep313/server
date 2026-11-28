import net from "node:net";
import { bytesToIP, ipToBytes, normalizeIP } from "./ipMatcher.js";

export const PP_VERSION_UNSPECIFIED = 0;
export const PP_VERSION_1 = 1;
export const PP_VERSION_2 = 2;

export const PP_COMMAND_LOCAL = 0x00;
export const PP_COMMAND_PROXY = 0x01;

const PP_PROTO_UNSPECIFIED = 0x00;
const PP_FAMILY_IPV4 = 0x10;
const PP_FAMILY_IPV6 = 0x20;
const PP_FAMILY_UNIX = 0x30;
const PP_TRANSPORT_STREAM = 0x01;

const V1_HEADER_PREFIX = Buffer.from("PROXY ");
const V2_SIGNATURE = Buffer.from("\r\n\r\n\x00\r\nQUIT\n", "latin1");
const CRLF = Buffer.from("\r\n");

export async function handleProxyProtocolInbound(cachedConn, metadata) {
  const header = await readProxyProtocolHeader(cachedConn);
  if (header.command === PP_COMMAND_LOCAL || header.transportProtocol === PP_PROTO_UNSPECIFIED) {
    return false;
  }
  if (header.sourceIp && header.sourcePort !== undefined) {
    metadata.sourceIp = normalizeIP(header.sourceIp);
    metadata.sourcePort = header.sourcePort;
    return true;
  }
  return false;
}

export async function readProxyProtocolHeader(cachedConn) {
  const first6 = await cachedConn.peek(6, 10000);
  if (first6.equals(V1_HEADER_PREFIX)) {
    return readHeaderV1(cachedConn);
  }
  if (first6.equals(V2_SIGNATURE.subarray(0, 6))) {
    const next6 = await cachedConn.peek(6, 10000);
    if (next6.equals(V2_SIGNATURE.subarray(6))) {
      return readHeaderV2(cachedConn);
    }
  }
  throw new Error("not a valid PROXY protocol header");
}

async function readHeaderV1(cachedConn) {
  const protoResult = await cachedConn.peekUntil([" ", CRLF], 10000);
  const proto = protoResult.data.toString("ascii");
  if (proto === "UNKNOWN") {
    if (protoResult.delimiter.equals(CRLF)) {
      return { version: PP_VERSION_1, command: PP_COMMAND_PROXY, transportProtocol: PP_PROTO_UNSPECIFIED };
    }
    await cachedConn.peekUntil([CRLF], 10000);
    return { version: PP_VERSION_1, command: PP_COMMAND_PROXY, transportProtocol: PP_PROTO_UNSPECIFIED };
  }
  if (proto !== "TCP4" && proto !== "TCP6") {
    throw new Error(`unrecognized v1 protocol type: ${proto}`);
  }
  const srcIpBuf = (await cachedConn.peekUntil([" "], 10000)).data.toString("ascii");
  if (!net.isIP(srcIpBuf)) {
    throw new Error(`invalid v1 source address: ${srcIpBuf}`);
  }
  await cachedConn.peekUntil([" "], 10000); // destination ip
  const srcPortStr = (await cachedConn.peekUntil([" "], 10000)).data.toString("ascii");
  const srcPort = Number(srcPortStr);
  if (!Number.isInteger(srcPort) || srcPort < 0 || srcPort > 65535) {
    throw new Error(`invalid v1 source port: ${srcPortStr}`);
  }
  await cachedConn.peekUntil([CRLF], 10000); // destination port

  return {
    version: PP_VERSION_1,
    command: PP_COMMAND_PROXY,
    transportProtocol: PP_TRANSPORT_STREAM | (proto === "TCP4" ? PP_FAMILY_IPV4 : PP_FAMILY_IPV6),
    sourceIp: normalizeIP(srcIpBuf),
    sourcePort: srcPort,
  };
}

async function readHeaderV2(cachedConn) {
  const [verCmd] = await cachedConn.peek(1, 10000);
  const version = verCmd & 0xf0;
  const command = verCmd & 0x0f;
  if (version !== 0x20) {
    throw new Error(`v2 version mismatch: ${version}`);
  }
  if (command !== PP_COMMAND_LOCAL && command !== PP_COMMAND_PROXY) {
    throw new Error(`bad v2 command: ${command}`);
  }
  const [familyProto] = await cachedConn.peek(1, 10000);
  const restLenBuf = await cachedConn.peek(2, 10000);
  const restLen = restLenBuf.readUInt16BE(0);
  const restBuf = await cachedConn.peek(restLen, 10000);

  const header = {
    version: PP_VERSION_2,
    command,
    transportProtocol: familyProto,
  };

  if (command === PP_COMMAND_PROXY) {
    const family = familyProto & 0xf0;
    if (family === PP_FAMILY_IPV4) {
      if (restBuf.length < 12) throw new Error("v2 IPv4 payload too short");
      header.sourceIp = bytesToIP(restBuf.subarray(0, 4));
      header.sourcePort = restBuf.readUInt16BE(8);
    } else if (family === PP_FAMILY_IPV6) {
      if (restBuf.length < 36) throw new Error("v2 IPv6 payload too short");
      header.sourceIp = bytesToIP(restBuf.subarray(0, 16));
      header.sourcePort = restBuf.readUInt16BE(32);
    } else if (family === PP_FAMILY_UNIX) {
      throw new Error("transport protocol unix socket is not supported");
    } else {
      throw new Error(`unrecognized transport protocol family: ${family}`);
    }
  }
  return header;
}

export function encodeProxyProtocolHeader(version, sourceIp, sourcePort, destIp, destPort) {
  const srcIp = normalizeIP(sourceIp);
  const dstIp = normalizeIP(destIp);
  const isV4 = net.isIPv4(srcIp);

  if (version === PP_VERSION_1) {
    const proto = isV4 ? "TCP4" : "TCP6";
    const safeDstIp = dstIp || (isV4 ? "0.0.0.0" : "::");
    const safeDstPort = destPort || 0;
    return Buffer.from(`PROXY ${proto} ${srcIp} ${safeDstIp} ${sourcePort} ${safeDstPort}\r\n`, "ascii");
  }

  if (version === PP_VERSION_2) {
    const family = isV4 ? PP_FAMILY_IPV4 : PP_FAMILY_IPV6;
    const srcBytes = ipToBytes(srcIp);
    const dstBytes = dstIp ? ipToBytes(dstIp) : Buffer.alloc(isV4 ? 4 : 16);
    const addrLen = isV4 ? 12 : 36;
    const out = Buffer.alloc(16 + addrLen);
    V2_SIGNATURE.copy(out, 0);
    out[12] = (PP_VERSION_2 << 4) | PP_COMMAND_PROXY;
    out[13] = family | PP_TRANSPORT_STREAM;
    out.writeUInt16BE(addrLen, 14);
    srcBytes.copy(out, 16);
    dstBytes.copy(out, 16 + srcBytes.length);
    out.writeUInt16BE(sourcePort, 16 + srcBytes.length + dstBytes.length);
    out.writeUInt16BE(destPort || 0, 18 + srcBytes.length + dstBytes.length);
    return out;
  }

  throw new Error(`unknown PROXY protocol version: ${version}`);
}
