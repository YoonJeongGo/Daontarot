import { defineNitroConfig } from "nitro/config";

// Minify the final Worker, including third-party modules. Keep dev builds readable.
export default defineNitroConfig({ minify: true });
