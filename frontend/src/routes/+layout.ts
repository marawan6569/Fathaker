// WebView 91/92 compatibility: SvelteKit's snapshot() restore uses Object.hasOwn (Chrome 93+).
if (typeof Object.hasOwn !== "function") {
  Object.defineProperty(Object, "hasOwn", {
    value: (obj: object, prop: PropertyKey) => Object.prototype.hasOwnProperty.call(obj, prop),
    configurable: true,
    writable: true,
  });
}

export const prerender = true;
export const trailingSlash = "always";
