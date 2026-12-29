export const SUPPRESS_RE = /\/\*\s*design-lint-disable-next-line\s+([a-z0-9-]+)(?:\s+--\s*(.*?))?\s*\*\//gi;

export const CSS_INHERIT_KEYWORD_RE = /^(?:inherit|unset|revert|revert-layer|initial)$/i;
export const FONT_SHORTHAND_KEYWORD_RE = /^(?:inherit|unset|revert|revert-layer|initial|caption|icon|menu|message-box|small-caption|status-bar)$/i;
export const SYSTEM_EMOJI_FONT_RE = /^['"]?(?:Apple Color Emoji|Segoe UI Emoji|Segoe UI Symbol|Noto Color Emoji|Twemoji Mozilla|EmojiOne Color)['"]?$/i;
export const GRADIENT_RE = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/gi;
export const BORDER_PROP_RE = /^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?$|^outline(?:-color)?$/;
export const AT_GROUP_RE = /^@(?:media|container|supports|layer|document|scope)\b/i;
export const GLOBAL_ROOT_RE = /(?:^|[\s,+~>(]):root(?=$|[\s.:#[,)>+~])/i;

export const AGENT_DECK_DESIGN_CONFIG = {
  cssDir: "src/styles",
  jsDir: "src",
  ignoreFiles: new Set(["index.css"]),
  tokenFiles: new Set([
    "base/tokens.css",
    "views/editor.css",
    "views/keyword.css",
    "views/memory-graph.css",
    "views/review.css",
  ]),
  fontFamilyAllowFiles: new Set(["base/tokens.css"]),
  backdropAllowFiles: new Set(["views/memory-graph.css"]),
  gradientTextAllowFiles: new Set(["views/keyword.css"]),
  scopedRootRules: {
    "views/settings.css": ".ad-settings",
    "views/settings-agents.css": ".ad-settings",
    "views/settings-tabs.css": ".ad-settings",
    "base/inline-note.css": ".ad-",
  },
  forbidRootFiles: new Set([
    "base/tokens.css",
    "base/pills.css",
    "base/inline-note.css",
  ]),
  importantAllowFiles: new Set(["base/motion.css"]),
  importantCaps: {
    "base/inline-note.css": 1, // hidden projection view toggle
    "views/keyword.css": 1, // prefers-reduced-motion override
    "views/memory-graph.css": 1, // prefers-reduced-motion override
  },
  edgeHighlightCaps: {
    "base/buttons.css": 1, // star active text-shadow glow
  },
  uppercaseCaps: {
    "base/pills.css": 1, // .ad-badge
    "views/keyword.css": 1, // TODOseq uppercase keyword parity
  },
  gradientCaps: {
    "base/buttons.css": 1, // .ad-btn--cta shimmer
    "base/controls.css": 3, // effort/model selector highlights
    "base/forms.css": 2, // select chevron arrows
    "views/sidebar.css": 5, // ambient header backdrop & focus glow
    "views/sidebar-cards.css": 3, // agent soft tint on cards
    "views/editor.css": 2, // running progress bar sweep
    "views/keyword.css": 1, // TODOseq gradient keyword parity
  },
  chromaticColorCaps: {
    "base/buttons.css": 1, // star glow text-shadow
    "base/controls.css": 4, // muted sand/violet controls
    "views/sidebar.css": 4, // ambient header radial glow + fly ghost shadow
    "views/memory-graph.css": 1, // canvas error ring border
    "views/memory-board.css": 2, // .ad-mem-review__conflicts alert tint
  },
};
