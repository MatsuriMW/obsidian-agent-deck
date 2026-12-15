// Cycle-free context resolver bridging micro-kernel bounded contexts and plain test mocks.

import { TypedEventBus } from "./event-bus.js";

const FALLBACK_CACHE = new WeakMap();
let kernelFactory = null;

/** Registers the full micro-kernel factory (invoked once by src/kernel/context.js). */
export function registerKernelFactory(factory) {
  kernelFactory = typeof factory === "function" ? factory : null;
}

/** Creates a host capability view backed by `plugin` with getter/setter transparency. */
export function createHostSurface(plugin) {
  const fnProp = (name) => (typeof plugin?.[name] === "function" ? (...args) => plugin[name](...args) : undefined);
  return {
    get app() { return plugin?.app; },
    set app(v) { if (plugin) plugin.app = v; },
    get manifest() { return plugin?.manifest; },
    set manifest(v) { if (plugin) plugin.manifest = v; },
    get settings() { return plugin?.settings; },
    set settings(v) { if (plugin) plugin.settings = v; },
    get vaultPath() { return plugin?.vaultPath; },
    set vaultPath(v) { if (plugin) plugin.vaultPath = v; },
    get manifestDir() { return plugin?.manifestDir; },
    set manifestDir(v) { if (plugin) plugin.manifestDir = v; },
    get pluginDir() { return plugin?.pluginDir; },
    set pluginDir(v) { if (plugin) plugin.pluginDir = v; },
    get unloaded() { return Boolean(plugin?._unloaded); },
    get isMobile() { return Boolean(plugin?.isMobile); },
    set unloaded(v) { if (plugin) plugin._unloaded = Boolean(v); },
    get _unloaded() { return Boolean(plugin?._unloaded); },
    set _unloaded(v) { if (plugin) plugin._unloaded = Boolean(v); },
    get localTrackingEnabled() { return plugin?._localTrackingEnabled !== false; },
    set localTrackingEnabled(v) { if (plugin) plugin._localTrackingEnabled = Boolean(v); },
    get editorInfoField() { return plugin?.editorInfoField; },
    set editorInfoField(v) { if (plugin) plugin.editorInfoField = v; },
    get api() { return plugin?.api; },
    set api(v) { if (plugin) plugin.api = v; },
    get notice() { return fnProp("notice"); },
    get saveSettings() { return fnProp("saveSettings"); },
    get saveSettingsSoon() { return fnProp("saveSettingsSoon"); },
    get readNote() { return fnProp("readNote"); },
    get writeNote() { return fnProp("writeNote"); },
    get addCommand() { return fnProp("addCommand"); },
    get addRibbonIcon() { return fnProp("addRibbonIcon"); },
    get register() { return fnProp("register"); },
    get registerEvent() { return fnProp("registerEvent"); },
    get registerDomEvent() { return fnProp("registerDomEvent"); },
    get registerInterval() { return fnProp("registerInterval"); },
    get registerEditorSuggest() { return fnProp("registerEditorSuggest"); },
    get registerMarkdownPostProcessor() { return fnProp("registerMarkdownPostProcessor"); },
    get registerObsidianProtocolHandler() { return fnProp("registerObsidianProtocolHandler"); },
    get sourceViewForPath() { return fnProp("sourceViewForPath"); },
    get viewForPath() { return fnProp("viewForPath"); },
    get loadData() { return fnProp("loadData"); },
    get saveData() { return fnProp("saveData"); },
  };
}

function makeFallbackProxy(plugin, staticEntries = {}) {
  const target = { ...staticEntries };
  return new Proxy(target, {
    get(obj, prop) {
      if (Reflect.has(obj, prop)) {
        const desc = Object.getOwnPropertyDescriptor(obj, prop);
        if (desc && (desc.get || desc.set)) return desc.get?.();
        return obj[prop];
      }
      if (!plugin) return undefined;
      const val = plugin[prop];
      return typeof val === "function" ? val.bind(plugin) : val;
    },
    set(obj, prop, value) {
      const desc = Object.getOwnPropertyDescriptor(obj, prop);
      if (desc?.set) {
        desc.set(value);
        return true;
      }
      if (plugin) plugin[prop] = value;
      else obj[prop] = value;
      return true;
    },
  });
}

/**
 * Combines live property descriptors with domain methods, honoring own-property test overrides on `plugin`.
 */
export function buildDomainSurface(plugin, descriptors, methods) {
  const surface = Object.defineProperties({}, Object.getOwnPropertyDescriptors(descriptors));
  for (const [name, fn] of Object.entries(methods)) {
    surface[name] = (...args) => (
      plugin
      && Object.prototype.hasOwnProperty.call(plugin, name)
      && typeof plugin[name] === "function"
      && !plugin[name].__adFacade
        ? plugin[name](...args)
        : fn(...args)
    );
  }
  return surface;
}

/**
 * Resolves the micro-kernel context for a plugin instance, kernel object, or plain test mock.
 * Guarantees isolated unit tests with mock plugins get live pass-through bounded contexts without cycles.
 */
export function resolveKernelContext(pluginOrCtx) {
  if (pluginOrCtx?.tracking && pluginOrCtx?.delegation && pluginOrCtx?.host && pluginOrCtx?.bus) {
    return pluginOrCtx;
  }
  if (pluginOrCtx?.kernel) return pluginOrCtx.kernel;
  if (!pluginOrCtx || typeof pluginOrCtx !== "object") {
    return {
      plugin: pluginOrCtx,
      bus: new TypedEventBus(),
      host: createHostSurface(null),
      tracking: makeFallbackProxy(null),
      delegation: makeFallbackProxy(null),
      journal: makeFallbackProxy(null),
      memory: makeFallbackProxy(null),
      ui: makeFallbackProxy(null),
    };
  }
  if (FALLBACK_CACHE.has(pluginOrCtx)) return FALLBACK_CACHE.get(pluginOrCtx);
  if (kernelFactory && Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(pluginOrCtx) || {}, "onload")) {
    const built = kernelFactory(pluginOrCtx);
    FALLBACK_CACHE.set(pluginOrCtx, built);
    return built;
  }
  const bus = pluginOrCtx.bus || new TypedEventBus();
  const host = createHostSurface(pluginOrCtx);
  const ctx = {
    plugin: pluginOrCtx,
    bus,
    host,
    tracking: makeFallbackProxy(pluginOrCtx),
    delegation: makeFallbackProxy(pluginOrCtx),
    journal: makeFallbackProxy(pluginOrCtx),
    memory: makeFallbackProxy(pluginOrCtx),
    ui: makeFallbackProxy(pluginOrCtx),
  };
  FALLBACK_CACHE.set(pluginOrCtx, ctx);
  return ctx;
}
