/**
 * Domain matcher matching ZBProxy's common/domain behavior:
 * - exact domains match case-insensitively
 * - domainSuffix starting with "." (e.g. ".hypixel.net") matches subdomains ("mc.hypixel.net")
 * - domainSuffix without leading "." (e.g. "hypixel.net") matches both root ("hypixel.net") and subdomains ("mc.hypixel.net")
 */
export class DomainMatcher {
  constructor(domains = [], domainSuffixes = []) {
    this.exact = new Set();
    this.rootAndSub = [];
    this.subOnly = [];

    for (const d of domains) {
      if (d) this.exact.add(d.toLowerCase());
    }
    const seenSuffix = new Set();
    for (const raw of domainSuffixes) {
      if (!raw) continue;
      const d = raw.toLowerCase();
      if (seenSuffix.has(d)) continue;
      seenSuffix.add(d);
      if (d.startsWith(".")) {
        this.subOnly.push(d);
      } else {
        this.exact.add(d);
        this.rootAndSub.push(`.${d}`);
      }
    }
  }

  match(domain) {
    if (!domain) return false;
    const normalized = domain.toLowerCase();
    if (this.exact.has(normalized)) return true;
    for (const suffix of this.subOnly) {
      if (normalized.endsWith(suffix)) return true;
    }
    for (const suffix of this.rootAndSub) {
      if (normalized.endsWith(suffix)) return true;
    }
    return false;
  }
}
