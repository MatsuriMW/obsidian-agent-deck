// Agent Deck — Traditional Chinese (Taiwan) string table.
// Split by domain under src/locales/zh-TW/ so each fragment stays compact.
// Duplicate keys across fragments are rejected by test/i18n.test.mjs.

import memory from "./zh-TW/memory.js";
import delegation from "./zh-TW/delegation.js";
import workbench from "./zh-TW/workbench.js";
import settings from "./zh-TW/settings.js";
import main from "./zh-TW/main.js";
import ui from "./zh-TW/ui.js";

export const fragments = { memory, delegation, workbench, settings, main, ui };

export default Object.assign({}, memory, delegation, workbench, settings, main, ui);
