import { bootstrap } from "./bootstrap/index.js";
import { loadConfig } from "./config/index.js";
import { modules } from "./modules.js";

await bootstrap(loadConfig(), modules);
