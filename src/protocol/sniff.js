import { sniffClientHandshake } from "./minecraft/sniff.js";

export const SNIFF_TYPE_ALL = "all";
export const SNIFF_TYPE_MINECRAFT = "minecraft";

export async function sniffProtocols(logger, conn, metadata, protocols = []) {
  let startPosition = conn.currentPosition();
  if (startPosition < 0) startPosition = 0;

  for (const proto of protocols) {
    const sniffAll = proto === SNIFF_TYPE_ALL;
    if (proto === SNIFF_TYPE_ALL || proto === SNIFF_TYPE_MINECRAFT) {
      if (!metadata.minecraft) {
        try {
          await sniffClientHandshake(conn, metadata);
        } catch (err) {
          logger.trace("Sniff error", { protocol: proto, err });
        }
      }
      if (sniffAll) return;
    } else {
      logger.warn("Unsupported protocol sniffer", { protocol: proto });
    }
    conn.rewind(startPosition);
  }
}
