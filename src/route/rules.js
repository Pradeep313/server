import { DomainMatcher } from "../common/domainMatcher.js";
import { IPMatcher, getIPVersion } from "../common/ipMatcher.js";
import { INTENT_STATUS, INTENT_TRANSFER } from "../common/mcprotocol.js";

const LIST_PREFIX = "list:";

function toListable(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function resolveStringSets(items, listMap, lowerCase = false) {
  const inlineSet = new Set();
  const sets = [inlineSet];
  for (const raw of toListable(items)) {
    const item = String(raw);
    if (item.startsWith(LIST_PREFIX)) {
      const tag = item.slice(LIST_PREFIX.length);
      const found = listMap.get(tag);
      if (!found) {
        throw new Error(`list [${tag}] is not found`);
      }
      sets.push(found);
    } else {
      inlineSet.add(lowerCase ? item.toLowerCase() : item);
    }
  }
  return sets;
}

export function createRule(ruleConfig, listMap) {
  const invert = Boolean(ruleConfig.Invert);
  const wrap = (fn) => ({
    config: ruleConfig,
    match(metadata) {
      const matched = fn(metadata);
      return invert ? !matched : matched;
    },
  });

  switch (ruleConfig.Type) {
    case "always":
      return wrap(() => true);

    case "and": {
      const subRules = (ruleConfig.Parameter || []).map((sub) => createRule(sub, listMap));
      return wrap((metadata) => subRules.every((r) => r.match(metadata)));
    }

    case "or": {
      const subRules = (ruleConfig.Parameter || []).map((sub) => createRule(sub, listMap));
      return wrap((metadata) => subRules.some((r) => r.match(metadata)));
    }

    case "ServiceName": {
      const sets = resolveStringSets(ruleConfig.Parameter, listMap);
      return wrap((metadata) => sets.some((s) => s.has(metadata.serviceName)));
    }

    case "SourceIPVersion": {
      const targetVersion = Number(ruleConfig.Parameter);
      if (targetVersion !== 4 && targetVersion !== 6) {
        throw new Error(`bad IP version [${ruleConfig.Parameter}]`);
      }
      return wrap((metadata) => getIPVersion(metadata.sourceIp) === targetVersion);
    }

    case "SourceIP": {
      const matcher = new IPMatcher();
      for (const raw of toListable(ruleConfig.Parameter)) {
        const entry = String(raw);
        if (entry.startsWith(LIST_PREFIX)) {
          const tag = entry.slice(LIST_PREFIX.length);
          const list = listMap.get(tag);
          if (!list) throw new Error(`list [${tag}] is not found`);
          for (const item of list) matcher.add(item);
        } else {
          matcher.add(entry);
        }
      }
      return wrap((metadata) => matcher.contains(metadata.sourceIp));
    }

    case "SourcePort": {
      const ports = new Set(toListable(ruleConfig.Parameter).map(Number));
      return wrap((metadata) => ports.has(metadata.sourcePort));
    }

    case "MinecraftHostname": {
      const param = ruleConfig.Parameter || {};
      const domains = [];
      const suffixes = [];
      for (const raw of toListable(param.Domain)) {
        const item = String(raw);
        if (item.startsWith(LIST_PREFIX)) {
          const list = listMap.get(item.slice(LIST_PREFIX.length));
          if (!list) throw new Error(`list [${item.slice(LIST_PREFIX.length)}] is not found`);
          domains.push(...list);
        } else {
          domains.push(item);
        }
      }
      for (const raw of toListable(param.DomainSuffix)) {
        const item = String(raw);
        if (item.startsWith(LIST_PREFIX)) {
          const list = listMap.get(item.slice(LIST_PREFIX.length));
          if (!list) throw new Error(`list [${item.slice(LIST_PREFIX.length)}] is not found`);
          suffixes.push(...list);
        } else {
          suffixes.push(item);
        }
      }
      const matcher = new DomainMatcher(domains, suffixes);
      return wrap((metadata) => {
        if (!metadata.minecraft) return false;
        return matcher.match(metadata.minecraft.cleanOriginDestination());
      });
    }

    case "MinecraftPlayerName": {
      const param = ruleConfig.Parameter;
      let rawLists;
      let lowerCase = false;
      if (param && typeof param === "object" && !Array.isArray(param)) {
        rawLists = param.Lists;
        lowerCase = Boolean(param.LowerCase);
      } else {
        rawLists = param;
      }
      const sets = resolveStringSets(rawLists, listMap, lowerCase);
      return wrap((metadata) => {
        if (!metadata.minecraft) return false;
        const name = lowerCase
          ? metadata.minecraft.playerName.toLowerCase()
          : metadata.minecraft.playerName;
        return sets.some((s) => s.has(name));
      });
    }

    case "MinecraftStatus":
      return wrap((metadata) => Boolean(metadata.minecraft && metadata.minecraft.nextState === INTENT_STATUS));

    case "MinecraftTransfer":
      return wrap((metadata) => Boolean(metadata.minecraft && metadata.minecraft.nextState === INTENT_TRANSFER));

    default:
      throw new Error(`rule type [${ruleConfig.Type}] is not found`);
  }
}
