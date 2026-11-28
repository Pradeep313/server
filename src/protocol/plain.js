import { buildOutboundDialer } from "../common/dialer.js";

export class PlainOutbound {
  constructor(logger, config) {
    this.logger = logger;
    this.config = config;
    this.router = null;
    this.dialer = null;
  }

  name() {
    return this.config?.Name || "";
  }

  postInitialize(router, provider) {
    this.router = router;
    this.dialer = buildOutboundDialer(this.config, provider);
  }

  reload(options) {
    this.config = options.config;
    this.postInitialize(this.router, options.provider);
  }

  async dial(host, port, metadata) {
    return this.dialer(host, port, metadata);
  }
}
