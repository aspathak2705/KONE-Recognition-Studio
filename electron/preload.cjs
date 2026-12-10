const { contextBridge } = require("electron");

const apiArg = process.argv.find((arg) => arg.startsWith("--kone-api-base="));
const apiBase = apiArg ? apiArg.slice("--kone-api-base=".length) : "http://127.0.0.1:8000";

contextBridge.exposeInMainWorld("__KONE_API_BASE__", apiBase);
