import { relayBidirectional } from "../common/cachedConn.js";
import { PlainOutbound } from "../protocol/plain.js";
import { sniffProtocols } from "../protocol/sniff.js";
import { RejectOutbound, ResetOutbound } from "./builtinOutbounds.js";
import { createRule } from "./rules.js";

const REJECT_OUTBOUND = new RejectOutbound();
const RESET_OUTBOUND = new ResetOutbound();

export function buildListMap(listsObj = {}) {
  const map = new Map();
  for (const [tag, items] of Object.entries(listsObj || {})) {
    if (Array.isArray(items)) {
      map.set(tag, new Set(items.map(String)));
    } else if (items && typeof items === "object") {
      // Go set.StringSet serializes as { "item": {} } or array
      map.set(tag, new Set(Object.keys(items)));
    } else {
      map.set(tag, new Set());
    }
  }
  return map;
}

export class Router {
  constructor(logger) {
    this.logger = logger;
    this.outboundMap = new Map();
    this.listMap = new Map();
    this.rules = [];
    this.defaultOutbound = null;
  }

  initialize({ config, outboundMap, lists }) {
    const listMap = buildListMap(lists);
    const rules = (config?.Rules || []).map((ruleConfig, idx) => {
      try {
        return createRule(ruleConfig, listMap);
      } catch (err) {
        throw new Error(`initialize rule [index=${idx}]: ${err.message}`);
      }
    });

    let defaultOutbound;
    if (config?.DefaultOutbound) {
      defaultOutbound = this._findOutbound(outboundMap, config.DefaultOutbound);
    } else {
      defaultOutbound = new PlainOutbound(this.logger, { Name: "default" });
      defaultOutbound.postInitialize(this, this);
    }

    this.outboundMap = outboundMap;
    this.listMap = listMap;
    this.rules = rules;
    this.defaultOutbound = defaultOutbound;
  }

  updateConfig(options) {
    this.initialize(options);
  }

  findOutboundByName(name) {
    return this._findOutbound(this.outboundMap, name);
  }

  _findOutbound(outboundMap, name) {
    if (name === "REJECT") return REJECT_OUTBOUND;
    if (name === "RESET") return RESET_OUTBOUND;
    const outbound = outboundMap.get(name);
    if (!outbound) {
      throw new Error(`outbound not found [${name}]`);
    }
    return outbound;
  }

  findListsByTag(tags = []) {
    return tags.map((tag) => {
      const list = this.listMap.get(tag);
      if (!list) {
        throw new Error(`list not found [${tag}]`);
      }
      return list;
    });
  }

  async handleConnection(cachedConn, metadata) {
    let outbound = this.defaultOutbound;

    try {
      for (let i = 0; i < this.rules.length; i++) {
        const rule = this.rules[i];
        if (!rule.match(metadata)) continue;

        this.logger.trace("Rule matched", { id: metadata.connectionId, rule_index: i });
        const ruleConfig = rule.config;

        if (ruleConfig.Sniff) {
          const sniffList = Array.isArray(ruleConfig.Sniff) ? ruleConfig.Sniff : [ruleConfig.Sniff];
          if (sniffList.length > 0) {
            await sniffProtocols(this.logger, cachedConn, metadata, sniffList);
          }
        }

        const rewrite = ruleConfig.Rewrite;
        if (rewrite) {
          if (rewrite.TargetAddress) {
            metadata.destinationHostname = rewrite.TargetAddress;
          }
          if (rewrite.TargetPort > 0) {
            metadata.destinationPort = rewrite.TargetPort;
          }
          if (rewrite.Minecraft) {
            if (!metadata.minecraft) {
              this.logger.debug("No Minecraft metadata, skipped rewrite", {
                id: metadata.connectionId,
                rule_index: i,
              });
            } else {
              if (rewrite.Minecraft.Hostname) {
                metadata.minecraft.rewrittenDestination = rewrite.Minecraft.Hostname;
              }
              if (rewrite.Minecraft.Port > 0) {
                metadata.minecraft.rewrittenPort = rewrite.Minecraft.Port;
              }
              if (rewrite.Minecraft.Intent > 0) {
                metadata.minecraft.nextState = rewrite.Minecraft.Intent;
              }
            }
          }
        }

        if (ruleConfig.Outbound) {
          outbound = this.findOutboundByName(ruleConfig.Outbound);
          break;
        }
      }

      if (typeof outbound.injectConnection === "function") {
        try {
          await outbound.injectConnection(cachedConn, metadata);
          this.logger.info("Handled outbound connection", {
            id: metadata.connectionId,
            outbound: outbound.name(),
          });
        } catch (err) {
          this.logger.warn("Handled outbound connection", {
            id: metadata.connectionId,
            outbound: outbound.name(),
            err,
          });
        }
        cachedConn.destroy();
        return;
      }

      if (metadata.destinationHostname && metadata.destinationPort > 0) {
        let remoteConn;
        try {
          remoteConn = await outbound.dial(metadata.destinationHostname, metadata.destinationPort, metadata);
          await relayBidirectional(remoteConn, cachedConn);
          this.logger.info("Handled outbound connection", {
            id: metadata.connectionId,
            outbound: outbound.name(),
          });
        } catch (err) {
          this.logger.warn("Handled outbound connection", {
            id: metadata.connectionId,
            outbound: outbound.name(),
            err,
          });
        } finally {
          if (remoteConn && !remoteConn.destroyed) remoteConn.destroy();
          cachedConn.destroy();
        }
        return;
      }

      this.logger.info("Closed leaked connection", { id: metadata.connectionId });
      cachedConn.destroy();
    } catch (err) {
      this.logger.warn("Error handling connection", { id: metadata.connectionId, err });
      cachedConn.destroy();
    }
  }
}
