export class RejectOutbound {
  name() {
    return "REJECT";
  }

  postInitialize() {}
  reload() {}

  async injectConnection(cachedConn) {
    cachedConn.end();
  }

  async dial() {
    throw new Error("injection required");
  }
}

export class ResetOutbound {
  name() {
    return "RESET";
  }

  postInitialize() {}
  reload() {}

  async injectConnection(cachedConn) {
    cachedConn.destroy(true);
  }

  async dial() {
    throw new Error("injection required");
  }
}
