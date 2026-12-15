import test from "node:test";
import assert from 'node:assert/strict';
import { DEFAULT_OBSIDIAN_STUB, loadPluginBundle } from './helpers/load-plugin.mjs';

test("confirm send", async () => {
const domObsidianStub = DEFAULT_OBSIDIAN_STUB.replace(
  /export class Modal \{[\s\S]*?\}\n/,
  `class TestElement {
  constructor(tag = 'div', options = {}) {
    this.tag = tag;
    this.cls = options.cls || '';
    this.text = options.text || '';
    this.textContent = options.text || '';
    this.children = [];
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.ownerDocument = { createElement: (t) => new TestElement(t) };
  }
  addClass() {}
  removeClass() {}
  setAttribute() {}
  appendChild(el) { this.children.push(el); return el; }
  createEl(tag, options) { const el = new TestElement(tag, options); this.children.push(el); return el; }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  focus() { this.focused = true; }
  empty() { this.children = []; }
  all() { return [this, ...this.children.flatMap(el => el.all())]; }
}
export class Modal {
  constructor(app) { this.app = app; this.contentEl = new TestElement(); this.modalEl = new TestElement(); }
  open() { this.onOpen?.(); }
  close() { this.closed = true; this.onClose?.(); }
}
`,
);

const { ConfirmSendModal } = await loadPluginBundle(
  "export { ConfirmSendModal } from './src/ui/modals/dialog.js';",
  { obsidianStub: domObsidianStub },
);

let sends = 0;
const open = async () => {
  const modal = new ConfirmSendModal({}, { agent: 'dsh', text: '- 示例任务', path: '日记.md', where: 'model · high' }, destination => {
    sends++;
    assert.equal(destination, 'desktop');
  });
  modal.onOpen();
  await new Promise((r) => setTimeout(r, 10));
  return modal;
};

const modal = await open();
const nodes = modal.contentEl.all();
assert.equal(nodes.filter(el => el.text === '发送').length, 1, 'send appears only once');
assert.equal(nodes.filter(el => el.text === '取消').length, 1, 'cancel appears only once');
assert.equal(nodes.filter(el => el.tag === 'kbd' || el.cls === 'ad-send__keys').length, 0, 'no duplicate shortcut footer');
const buttons = nodes.filter(el => el.tag === 'button');
assert.equal(buttons.length, 2);
assert.ok(buttons[1].focused, 'send retains keyboard focus');
buttons[0].onclick();
assert.ok(modal.closed);
assert.equal(sends, 0, 'cancel never delegates');

const second = await open();
second.contentEl.all().find(el => el.cls === 'ad-btn ad-send__go').onclick();
assert.ok(second.closed);
assert.equal(sends, 1, 'send delegates once');

let staged = 0;
const third = new ConfirmSendModal({}, {
  agent: 'dsh',
  text: '- 示例任务',
  path: '日记.md',
  where: 'model · high',
  wipInfo: { active: 3, limit: 3 },
  onStage: () => { staged++; },
}, () => { sends++; });
third.onOpen();
await new Promise((r) => setTimeout(r, 10));
const thirdButtons = third.contentEl.all().filter(el => el.tag === 'button');
assert.equal(thirdButtons.length, 3, 'WIP limit shows soft stage button alongside cancel and send');
assert.ok(thirdButtons[2].focused, 'send still retains keyboard focus when WIP hint is shown');
thirdButtons[1].onclick();
assert.ok(third.closed);
assert.equal(staged, 1, 'stage button calls onStage');
assert.equal(sends, 1, 'stage button does not delegate');
console.log('PASS confirm send: one action pair, cancel and send behavior, keyboard focus');
});
