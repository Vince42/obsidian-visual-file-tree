import { copyFile } from "node:fs/promises";

const source = new URL("./src/main.js", import.meta.url);
const bundle = new URL("./main.js", import.meta.url);

await copyFile(source, bundle);
