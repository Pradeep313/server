import net from "node:net";

/**
 * Unmaps IPv4-mapped IPv6 addresses (e.g., "::ffff:127.0.0.1" -> "127.0.0.1")
 * and strips zone IDs if present.
 */
export function normalizeIP(rawIp) {
  if (!rawIp) return "";
  const zoneIdx = rawIp.indexOf("%");
  const ip = zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp;
  if (ip.startsWith("::ffff:") || ip.startsWith("::FFFF:")) {
    const maybeV4 = ip.slice(7);
    if (net.isIPv4(maybeV4)) {
      return maybeV4;
    }
  }
  return ip;
}

export function getIPVersion(ip) {
  const normalized = normalizeIP(ip);
  if (net.isIPv4(normalized)) return 4;
  if (net.isIPv6(normalized)) return 6;
  return 0;
}

function ipv4ToBigInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) throw new Error(`Invalid IPv4: ${ip}`);
  let n = 0n;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error(`Invalid IPv4: ${ip}`);
    n = (n << 8n) | BigInt(v);
  }
  return n;
}

function ipv6ToBigInt(ip) {
  // Expand "::"
  let [head, tail] = ip.split("::");
  if (ip.split("::").length > 2) throw new Error(`Invalid IPv6: ${ip}`);

  const parseGroups = (part) => {
    if (!part) return [];
    const groups = part.split(":");
    const result = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.includes(".")) {
        // Embedded IPv4 at the end
        const v4 = ipv4ToBigInt(g);
        result.push(Number((v4 >> 16n) & 0xffffn));
        result.push(Number(v4 & 0xffffn));
      } else {
        const val = parseInt(g, 16);
        if (Number.isNaN(val) || val < 0 || val > 0xffff) throw new Error(`Invalid IPv6: ${ip}`);
        result.push(val);
      }
    }
    return result;
  };

  const headGroups = parseGroups(head);
  const tailGroups = tail !== undefined ? parseGroups(tail) : [];
  const missing = 8 - (headGroups.length + tailGroups.length);
  if ((tail === undefined && missing !== 0) || missing < 0) {
    throw new Error(`Invalid IPv6: ${ip}`);
  }
  const full = [...headGroups, ...new Array(missing).fill(0), ...tailGroups];
  let n = 0n;
  for (const g of full) {
    n = (n << 16n) | BigInt(g);
  }
  return n;
}

export function ipToBytes(ip) {
  const normalized = normalizeIP(ip);
  if (net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number);
    return Buffer.from(parts);
  }
  if (net.isIPv6(normalized)) {
    let val = ipv6ToBigInt(normalized);
    const buf = Buffer.alloc(16);
    for (let i = 15; i >= 0; i--) {
      buf[i] = Number(val & 0xffn);
      val >>= 8n;
    }
    return buf;
  }
  throw new Error(`Invalid IP address: ${ip}`);
}

export function bytesToIP(buf) {
  if (buf.length === 4) {
    return `${buf[0]}.${buf[1]}.${buf[2]}.${buf[3]}`;
  }
  if (buf.length === 16) {
    // Check IPv4-mapped IPv6
    let isMapped = true;
    for (let i = 0; i < 10; i++) {
      if (buf[i] !== 0) {
        isMapped = false;
        break;
      }
    }
    if (isMapped && buf[10] === 0xff && buf[11] === 0xff) {
      return `${buf[12]}.${buf[13]}.${buf[14]}.${buf[15]}`;
    }
    const groups = [];
    for (let i = 0; i < 16; i += 2) {
      groups.push(buf.readUInt16BE(i).toString(16));
    }
    return groups.join(":");
  }
  throw new Error(`Invalid IP buffer length: ${buf.length}`);
}

export class IPMatcher {
  constructor(entries = []) {
    this.v4Cidrs = [];
    this.v6Cidrs = [];
    for (const entry of entries) {
      this.add(entry);
    }
  }

  add(entry) {
    const slashIdx = entry.lastIndexOf("/");
    let rawIp = entry;
    let prefixLen = null;
    if (slashIdx >= 0) {
      rawIp = entry.slice(0, slashIdx);
      prefixLen = Number(entry.slice(slashIdx + 1));
      if (!Number.isInteger(prefixLen) || prefixLen < 0) {
        throw new Error(`bad IP address or CIDR [${entry}]`);
      }
    }

    const ip = normalizeIP(rawIp);
    if (net.isIPv4(ip)) {
      const maxBits = 32;
      const bits = prefixLen === null ? maxBits : prefixLen;
      if (bits > maxBits) throw new Error(`bad IPv4 CIDR [${entry}]`);
      const mask = bits === 0 ? 0n : ((0xffffffffn << BigInt(maxBits - bits)) & 0xffffffffn);
      const netAddr = ipv4ToBigInt(ip) & mask;
      this.v4Cidrs.push({ netAddr, mask });
    } else if (net.isIPv6(ip)) {
      const maxBits = 128;
      const bits = prefixLen === null ? maxBits : prefixLen;
      if (bits > maxBits) throw new Error(`bad IPv6 CIDR [${entry}]`);
      const fullMask = (1n << 128n) - 1n;
      const mask = bits === 0 ? 0n : ((fullMask << BigInt(maxBits - bits)) & fullMask);
      const netAddr = ipv6ToBigInt(ip) & mask;
      this.v6Cidrs.push({ netAddr, mask });
    } else {
      throw new Error(`bad IP address or CIDR [${entry}]`);
    }
  }

  contains(rawIp) {
    const ip = normalizeIP(rawIp);
    if (net.isIPv4(ip)) {
      if (this.v4Cidrs.length === 0) return false;
      const val = ipv4ToBigInt(ip);
      for (const { netAddr, mask } of this.v4Cidrs) {
        if ((val & mask) === netAddr) return true;
      }
      return false;
    }
    if (net.isIPv6(ip)) {
      if (this.v6Cidrs.length === 0) return false;
      const val = ipv6ToBigInt(ip);
      for (const { netAddr, mask } of this.v6Cidrs) {
        if ((val & mask) === netAddr) return true;
      }
      return false;
    }
    return false;
  }
}
