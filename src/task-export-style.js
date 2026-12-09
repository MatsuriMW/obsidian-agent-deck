// Standalone CSS stylesheet embedded into HTML/PDF task record exports.
export const TASK_EXPORT_STYLE = `
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
    font-size: 13px;
    line-height: 1.62;
    color: #1f2328;
    background: #ffffff;
    overflow-wrap: anywhere;
  }
  @media print { body { padding: 0; } }
  .ad-ex-doc { max-width: 920px; margin: 0 auto; }
  .ad-ex-header {
    margin-bottom: 16px;
    padding-bottom: 12px;
    border-bottom: 1px solid #d8dee4;
  }
  .ad-ex-header h1 {
    margin: 0 0 8px;
    font-size: 20px;
    line-height: 1.35;
    color: #111827;
  }
  .ad-ex-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }
  .ad-ex-chip {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    color: #4b5563;
    background: #f3f4f6;
    border: 1px solid #e5e7eb;
  }
  .ad-ex-chip--view {
    color: #5b537a;
    background: #f4f2f8;
    border-color: #dcd6ea;
  }
  .ad-ex-source { font-size: 11.5px; color: #57606a; }
  h2, h3, h4 { margin: 14px 0 8px; line-height: 1.35; color: #111827; }
  h2 { font-size: 15px; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 10px; }
  ul, ol { padding-left: 22px; }
  li { margin: 4px 0; }
  blockquote {
    padding: 6px 12px;
    border-left: 3px solid #d0d7de;
    color: #57606a;
    background: #f6f8fa;
    border-radius: 0 6px 6px 0;
  }
  code, .ad-rt-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    background: #f3f4f6;
    padding: 1px 4px;
    border-radius: 4px;
  }
  pre {
    background: #f6f8fa;
    border: 1px solid #e5e7eb;
    border-radius: 6px;
    padding: 10px 12px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  pre code { background: none; padding: 0; }
  a, .ad-rt-link { color: #0969da; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .ad-wikilink {
    color: #5b537a;
    background: #f4f2f8;
    padding: 0 4px;
    border-radius: 4px;
  }
  .ad-record-view-wrap {
    border: 1px solid #d8dee4;
    border-radius: 10px;
    background: #f9fafb;
    overflow: hidden;
  }
  .ad-record-table {
    width: 100%;
    border-collapse: collapse;
    margin: 0;
    font-size: 12.5px;
    background: #ffffff;
  }
  .ad-record-table thead { display: table-header-group; }
  .ad-record-table th {
    padding: 7px 10px;
    font-size: 11px;
    font-weight: 600;
    color: #57606a;
    text-align: left;
    white-space: nowrap;
    background: #f6f8fa;
    border-bottom: 1px solid #d8dee4;
  }
  .ad-record-table td {
    padding: 8px 10px;
    vertical-align: top;
    text-align: left;
    border-bottom: 1px solid #eaeef2;
  }
  .ad-record-table tbody tr { break-inside: avoid; }
  .ad-record-table tbody tr:last-child td { border-bottom: 0; }
  .ad-rt-round {
    width: 1%;
    white-space: nowrap;
    color: #57606a;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
  }
  .ad-rt-round-num { font-weight: 600; color: #57606a; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
  .ad-rt-badge, .ad-rt-step {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 10.5px;
    font-weight: 500;
    line-height: 1.4;
    background: #ffffff;
    color: #57606a;
    border: 1px solid #d0d7de;
  }
  .ad-rt-badge--result { color: #746d94; border-color: #cbc6db; }
  .ad-rt-badge--summary { color: #4d725d; border-color: #bcd3c5; }
  .ad-rt-badge--question { color: #8c663f; border-color: #dec8b0; }
  .ad-rt-badge--btw { color: #8c663f; border-color: #dec8b0; }
  .ad-rt-badge--todo { color: #965553; border-color: #dfc0be; }
  .ad-rt-prompt { width: 34%; color: #4b5563; }
  .ad-rt-sub-list {
    margin-top: 6px;
    padding: 4px 0 2px 10px;
    border-left: 2px solid #d8dee4;
    font-size: 12px;
    color: #4b5563;
  }
  .ad-rt-sub-item { display: flex; gap: 6px; align-items: baseline; }
  .ad-rt-sub-item + .ad-rt-sub-item { margin-top: 3px; }
  .ad-rt-sub-dot { color: #8c959f; flex: none; }
  .ad-rt-cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    padding: 12px;
  }
  @media (max-width: 560px) { .ad-rt-cards { grid-template-columns: 1fr; } }
  .ad-rt-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #d8dee4;
    background: #ffffff;
    font-size: 12.5px;
    break-inside: avoid;
  }
  .ad-rt-card.is-span { grid-column: 1 / -1; }
  .ad-rt-card__head, .ad-rt-tl-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .ad-rt-card__time { margin-left: auto; font-size: 11px; color: #6e7781; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .ad-rt-card__prompt { font-weight: 600; color: #111827; padding-bottom: 5px; border-bottom: 1px solid #eaeef2; }
  .ad-rt-card__body { color: #374151; }
  .ad-rt-timeline {
    position: relative;
    padding: 12px 14px 12px 26px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .ad-rt-timeline::before {
    content: "";
    position: absolute;
    left: 15px;
    top: 18px;
    bottom: 18px;
    width: 1px;
    background: #d0d7de;
  }
  .ad-rt-timeline--timed { padding-left: 78px; }
  .ad-rt-timeline--timed::before { left: 67px; }
  .ad-rt-timeline--dated { padding-left: 110px; }
  .ad-rt-timeline--dated::before { left: 99px; }
  .ad-rt-tl-item {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 8px 10px;
    border-radius: 7px;
    background: #ffffff;
    border: 1px solid #eaeef2;
    break-inside: avoid;
  }
  .ad-rt-tl-dot {
    position: absolute;
    left: -15px;
    top: 13px;
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: #746d94;
    box-shadow: 0 0 0 3px #f9fafb;
  }
  .ad-rt-tl-item--summary .ad-rt-tl-dot { background: #6f8f7c; }
  .ad-rt-tl-item--question .ad-rt-tl-dot { background: #a9845f; }
  .ad-rt-tl-item--todo .ad-rt-tl-dot { background: #a86f6d; }
  .ad-rt-tl-time {
    position: absolute;
    right: calc(100% + 20px);
    top: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: #57606a;
    white-space: nowrap;
  }
  .ad-rt-tl-prompt {
    padding: 5px 8px;
    border-radius: 6px;
    background: #f6f8fa;
    border: 1px solid #e5e7eb;
    font-size: 12px;
    color: #4b5563;
  }
  .ad-rt-tl-reply {
    padding-left: 8px;
    border-left: 2px solid #b4aec9;
    font-size: 12.5px;
    color: #1f2328;
  }
  .ad-rt-footer {
    border-top: 1px solid #d8dee4;
    background: #f6f8fa;
  }
  .ad-rt-footer-item {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
    padding: 6px 10px;
    font-size: 11.5px;
    color: #57606a;
  }
  .ad-rt-footer-item + .ad-rt-footer-item { border-top: 1px solid #eaeef2; }
  .ad-rt-footer-meta { color: #6e7781; }
  .ad-ex-notes {
    margin-top: 16px;
    padding: 12px 14px;
    border: 1px solid #d8dee4;
    border-radius: 8px;
    background: #ffffff;
  }
  .ad-ex-notes > h2 { margin-top: 0; font-size: 13.5px; color: #374151; }
`;
