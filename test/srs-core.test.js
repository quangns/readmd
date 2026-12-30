import test from 'node:test';
import assert from 'node:assert/strict';
import { marked } from 'marked';
import { closeStrayFences, emptySubgraphsToNodes, flowchartToSequence, outline, toText } from '../public/js/srs-core.js';

const F = '```';
const EMPTY = 'flowchart LR\n  subgraph SELF["openapi-auth-live-build"]\n  end';

test('subgraph rỗng thành node, giữ id và nhãn', () => {
  assert.equal(emptySubgraphsToNodes(EMPTY), 'flowchart LR\n  SELF["openapi-auth-<br/>live-build"]');
  assert.equal(
    emptySubgraphsToNodes('graph TD\nsubgraph A\n  direction TB\n  %% trống\n\nend\nX --> A'),
    'graph TD\nA["A"]\nX --> A',
  );
  assert.equal(emptySubgraphsToNodes('graph TD\nsubgraph Hệ thống ngoài\nend'), 'graph TD\nsgEmpty1["Hệ thống ngoài"]');
  assert.equal(emptySubgraphsToNodes('graph TD\nsubgraph "Hệ thống"\nend'), 'graph TD\nsgEmpty1["Hệ thống"]');
});

test('subgraph lồng nhau: chỉ đổi khung rỗng bên trong', () => {
  assert.equal(
    emptySubgraphsToNodes('flowchart LR\nsubgraph P[Cha]\n  subgraph Q[Con]\n  end\nend'),
    'flowchart LR\nsubgraph P[Cha]\n  Q["Con"]\nend',
  );
});

test('không đụng tới subgraph có nội dung và loại sơ đồ khác', () => {
  for (const src of [
    'flowchart LR\nsubgraph S[x]\n  A --> B\nend',
    'sequenceDiagram\nsubgraph S\nend',
    'flowchart LR\nsubgraph S[x]', // thiếu end: để Mermaid báo lỗi
  ]) assert.equal(emptySubgraphsToNodes(src), src);
});

test('dấu nháy dính sau ``` đóng khối vẫn đóng được sơ đồ', () => {
  const md = `"\nDán\n\n${F}mermaid\n${EMPTY}\n${F} "\n\n# Sau`;
  assert.equal(closeStrayFences(md), `"\nDán\n\n${F}mermaid\n${EMPTY}\n${F}\n"\n\n# Sau`);
  const o = outline(md, { lexer: marked.lexer });
  assert.equal(o.diagrams.length, 1);
  assert.deepEqual(o.headings.map((h) => h.text), ['Sau']);
  assert.doesNotMatch(toText(md, { lexer: marked.lexer }), /```/);
  const crlf = md.replace(/\n/g, '\r\n');
  assert.equal(outline(crlf, { lexer: marked.lexer }).headings.length, 1);
});

test('không đổi khối đúng cú pháp, khối ngôn ngữ khác, ví dụ trong khối ````', () => {
  for (const md of [
    `${F}mermaid\n${EMPTY}\n${F}\n"x"`,
    `${F}bash\necho\n${F} "\n${F}`,
    `${F}${'`'}md\n${F}mermaid\n${EMPTY}\n${F} "\n${F}${'`'}`,
  ]) assert.equal(closeStrayFences(md), md);
});

test('tên cột dài có gạch nối ngắt đúng ở dấu -, không thêm gạch', () => {
  const seq = flowchartToSequence('flowchart LR\n  A[Client] --> S["openapi-auth-live-build"]');
  assert.match(seq, / as openapi-auth-<br\/>live-build$/m);
});
