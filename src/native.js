// Talks to the Swift side of the app.
export const native = (type, data = {}) => {
  const h = window.webkit?.messageHandlers?.native;
  return h ? h.postMessage({ type, ...data }) : Promise.resolve(null);
};
