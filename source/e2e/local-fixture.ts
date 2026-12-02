import { expect, test as base } from "@playwright/test";

/** Enable with LOCAL_E2E_ONLY=1 for credential-free, loopback-only checks. */
export const test = base.extend({
  context: async ({ context, baseURL }, provideContext) => {
    if (process.env.LOCAL_E2E_ONLY === "1") {
      const local = (url: string) =>
        ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
      if (!baseURL || !local(baseURL)) throw new Error("Local E2E requires a loopback server");
      await context.route("**/*", (route) =>
        local(route.request().url()) ? route.continue() : route.abort(),
      );
      await context.routeWebSocket("**/*", (socket) =>
        local(socket.url()) ? socket.connectToServer() : socket.close(),
      );
    }
    await provideContext(context);
  },
});
export { expect };
