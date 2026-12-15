// Shared CodeMirror 6 refresh effect and workspace decoration refresh trigger.

import { StateEffect } from "@codemirror/state";

export const refreshEffect = StateEffect.define();

export async function dispatchRefresh(plugin) {
  const app = plugin?.kernel?.host?.app || plugin?.app;
  app?.workspace?.iterateAllLeaves?.((leaf) => {
    const view = leaf.view;
    const cm = view && view.editor && view.editor.cm;
    if (cm) { try { cm.dispatch({ effects: refreshEffect.of(null) }); } catch { /* closed */ } }
  });
}
