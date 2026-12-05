// Passing this transport explicitly lets public server functions skip the client session lookup.
export function publicServerFnFetch(...args: Parameters<typeof fetch>): ReturnType<typeof fetch> {
  return globalThis.fetch(...args);
}
