function developmentLog(method: "log" | "warn" | "debug") {
  return (...args: unknown[]) => { if (import.meta.env.DEV) console[method](...args); };
}

export const logger = {
  error: (...args: unknown[]) => console.error(...args),
  debug: developmentLog("debug"),
  log: developmentLog("log"),
  warn: developmentLog("warn"),
};
