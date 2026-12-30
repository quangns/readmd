// convertSRS — đọc Markdown, xem trực tiếp hoặc xuất PDF / TXT.
// Thư viện marked, DOMPurify, hljs được nạp dạng global từ /vendor/libs.js;
// mermaid (~5 MB) chỉ nạp khi cần vẽ sơ đồ (loadMermaid).
import {
  diagramInfo, toText, slugger, splitFrontmatter, flowchartToSequence, liftDiagramCaptions, escapeSequenceSemicolons,
  emptySubgraphsToNodes,
} from './srs-core.js';
import {
  FORMATS as T2J_FORMATS, convertToJson, XmlDoc, xmlOpenTag, xmlIsInline, xmlCompact, xmlBlockChildren,
} from './text2json.js';
import {
  hashBytes, formatDigest, bytesToBase64, base64ToBytes, decodeJwt, utf8Bytes, utf8Text, hexDump,
  KEY_ALGOS, keyAlgoSupported, generateKeys, exportKeys, keyFormats, keyFingerprint, selfTestKeys,
  PASSWORD_SETS, generatePassword, passwordStrength,
} from './crypto-tools.js';
import { totp } from './totp.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const el = {
  fileInput: $('#fileInput'), dropzone: $('#dropzone'),
  pasteBox: $('#pasteBox'),
  fileLabel: $('#fileLabel'), fileName: $('#fileName'), fileMeta: $('#fileMeta'),
  btnPdf: $('#btnPdf'), btnTxt: $('#btnTxt'), btnPrint: $('#btnPrint'), btnMd: $('#btnMd'), btnCopyRaw: $('#btnCopyRaw'),
  btnDownload: $('#btnDownload'), btnMdTop: $('#btnMdTop'), dlWrap: $('#dlWrap'),
  toc: $('#toc'), tocCount: $('#tocCount'),
  empty: $('#empty'), skeleton: $('#skeleton'), doc: $('#doc'), docBody: $('#docBody'),
  rawView: $('#rawView'), optWrap: $('#optWrap'),
  editor: $('#editor'), txtPreview: $('#txtPreview'), status: $('#status'),
  dropOverlay: $('#dropOverlay'),
  btnPrintMenu: $('#btnPrintMenu'), printMenu: $('#printMenu'), btnPdfMenu: $('#btnPdfMenu'),
  viewer: $('#viewer'), viewerStage: $('#viewerStage'), viewerTitle: $('#viewerTitle'), viewerZoom: $('#viewerZoom'),
  toast: $('#toast'),
};

const state = {
  markdown: '',
  fileName: '',
  source: '',
  title: '',
  headings: [],
  renderSeq: 0,
  diagramErrors: 0,
  diagrams: [],
};

// ---------- Theme: sáng / tối / theo hệ thống ----------
// Lựa chọn lưu trong localStorage; script nhỏ trong <head> đã đặt data-theme trước khi vẽ trang
const THEME_KEY = 'convertsrs-theme';
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
let themeOverride = null; // ép tạm 'light' khi in bằng trình duyệt

function themeMode() {
  const m = localStorage.getItem(THEME_KEY);
  return m === 'light' || m === 'dark' ? m : 'system';
}
function effectiveTheme() {
  if (themeOverride) return themeOverride;
  const m = themeMode();
  return m === 'system' ? (darkQuery.matches ? 'dark' : 'light') : m;
}
function applyTheme() {
  const before = document.documentElement.dataset.theme;
  const theme = effectiveTheme();
  document.documentElement.dataset.theme = theme;
  $$('[data-theme-option]').forEach((b) => {
    const on = b.dataset.themeOption === themeMode();
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', String(on));
  });
  return before !== theme ? repaintDiagrams() : Promise.resolve();
}
$$('[data-theme-option]').forEach((b) => b.addEventListener('click', () => {
  const mode = b.dataset.themeOption;
  if (mode === 'system') localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, mode);
  applyTheme();
}));
darkQuery.addEventListener('change', () => { if (themeMode() === 'system') applyTheme(); });

// Vercel giới hạn request 4.5 MB; bản desktop tạo PDF ngay trên máy nên không giới hạn
const PDF_BODY_LIMIT = window.desktop ? Infinity : 4.3 * 1024 * 1024;

// ---------- Mermaid ----------
const FONT = "'Be Vietnam Pro', 'Segoe UI', Arial, sans-serif";
const MERMAID_BASE = {
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  fontFamily: FONT,
  htmlLabels: false, // nhãn bằng <text> thuần SVG: in PDF, xuất PNG/SVG đều chuẩn
  // Thu gọn khoảng cách để sơ đồ vừa bề rộng trang A4 (~170mm) mà chữ không bị co quá nhỏ
  flowchart: { htmlLabels: false, curve: 'basis', padding: 12, nodeSpacing: 32, rankSpacing: 40 },
  // Sequence: cột hẹp + tự xuống dòng nhãn dài để sơ đồ vừa khổ trang mà chữ vẫn ≥ 12px
  sequence: {
    useMaxWidth: true, mirrorActors: false, wrap: true, wrapPadding: 8,
    width: 118, height: 44, actorMargin: 30, boxMargin: 8, boxTextMargin: 4,
    noteMargin: 8, messageMargin: 30, diagramMarginX: 8, diagramMarginY: 8,
    actorFontSize: 13, messageFontSize: 13, noteFontSize: 12,
    messageFontFamily: FONT, actorFontFamily: FONT, noteFontFamily: FONT,
  },
  er: { useMaxWidth: true },
  gantt: { useMaxWidth: true, useWidth: 760, barHeight: 22, fontSize: 12, sectionFontSize: 12, leftPadding: 110, axisFormat: '%d/%m', todayMarker: 'off' },
};

const MERMAID_THEMES = {
  light: {
    fontFamily: FONT,
    fontSize: '14px',
    background: '#F8FAFC',
    primaryColor: '#EAF1F8',
    primaryBorderColor: '#2B6CB0',
    primaryTextColor: '#18181B',
    secondaryColor: '#F4F4F5',
    secondaryBorderColor: '#A1A1AA',
    tertiaryColor: '#FFFFFF',
    tertiaryBorderColor: '#D4D4D8',
    lineColor: '#52525B',
    textColor: '#18181B',
    noteBkgColor: '#FFF8E6',
    noteBorderColor: '#D9B65C',
    noteTextColor: '#18181B',
    actorBkg: '#EAF1F8',
    actorBorder: '#2B6CB0',
    signalColor: '#3F3F46',
    labelBoxBkgColor: '#EAF1F8',
    labelBoxBorderColor: '#2B6CB0',
    edgeLabelBackground: '#FFFFFF',
    clusterBkg: '#FFFFFF',
    clusterBorder: '#D4D4D8',
  },
  dark: {
    darkMode: true,
    fontFamily: FONT,
    fontSize: '14px',
    background: '#1F1F23',
    primaryColor: '#1B2A3A',
    primaryBorderColor: '#6AA5E0',
    primaryTextColor: '#E4E4E7',
    secondaryColor: '#27272A',
    secondaryBorderColor: '#52525B',
    tertiaryColor: '#18181B',
    tertiaryBorderColor: '#3F3F46',
    lineColor: '#A1A1AA',
    textColor: '#E4E4E7',
    mainBkg: '#1B2A3A',
    nodeBorder: '#6AA5E0',
    noteBkgColor: '#3A3420',
    noteBorderColor: '#A68A3C',
    noteTextColor: '#E4E4E7',
    actorBkg: '#1B2A3A',
    actorBorder: '#6AA5E0',
    actorTextColor: '#E4E4E7',
    actorLineColor: '#71717A',
    signalColor: '#D4D4D8',
    signalTextColor: '#E4E4E7',
    labelBoxBkgColor: '#1B2A3A',
    labelBoxBorderColor: '#6AA5E0',
    labelTextColor: '#E4E4E7',
    loopTextColor: '#E4E4E7',
    sequenceNumberColor: '#18181B',
    edgeLabelBackground: '#18181B',
    clusterBkg: '#18181B',
    clusterBorder: '#3F3F46',
    titleColor: '#E4E4E7',
    attributeBackgroundColorOdd: '#1F1F23',
    attributeBackgroundColorEven: '#18181B',
    taskBkgColor: '#1B2A3A',
    taskBorderColor: '#6AA5E0',
    taskTextColor: '#E4E4E7',
    taskTextDarkColor: '#E4E4E7',
    taskTextOutsideColor: '#E4E4E7',
    activeTaskBkgColor: '#24456B',
    activeTaskBorderColor: '#6AA5E0',
    doneTaskBkgColor: '#3F3F46',
    doneTaskBorderColor: '#71717A',
    gridColor: '#3F3F46',
    sectionBkgColor: '#1F1F23',
    altSectionBkgColor: '#18181B',
    sectionBkgColor2: '#1F1F23',
  },
};

// mermaid.initialize là cấu hình toàn cục → xếp hàng các lượt render để không lẫn theme
// mermaid rất nặng → chỉ tải script lần đầu có sơ đồ cần vẽ, các lần sau dùng lại
let mermaidLoading = null;
function loadMermaid() {
  if (window.mermaid) return Promise.resolve();
  mermaidLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/mermaid.js';
    s.onload = () => resolve();
    s.onerror = () => {
      mermaidLoading = null; // cho phép thử lại ở lượt render sau
      s.remove();
      reject(new Error('Không tải được thư viện vẽ sơ đồ (mermaid)'));
    };
    document.head.append(s);
  });
  return mermaidLoading;
}

let mermaidQueue = Promise.resolve();
let mermaidSeq = 0;
function renderMermaid(src, theme) {
  const job = mermaidQueue.then(async () => {
    await loadMermaid();
    mermaid.initialize({ ...MERMAID_BASE, themeVariables: MERMAID_THEMES[theme] });
    const id = `mmd-${++mermaidSeq}`;
    try {
      return (await mermaid.render(id, emptySubgraphsToNodes(escapeSequenceSemicolons(src)))).svg;
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  });
  mermaidQueue = job.catch(() => {});
  return job;
}

// ---------- Markdown ----------
function createRenderer(slug, headings, diagrams) {
  const renderer = new marked.Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const html = this.parser.parseInline(tokens);
    const text = tokens.map((t) => t.raw).join('').replace(/[*_`~]/g, '').trim() || 'muc';
    const id = slug(text);
    headings.push({ depth, text: htmlToText(html), id });
    return `<h${depth} id="${id}">${html}</h${depth}>\n`;
  };

  renderer.code = function ({ text, lang }) {
    const language = (lang || '').trim().split(/\s+/)[0].toLowerCase();
    if (language === 'mermaid') {
      const info = diagramInfo(text);
      const isFlow = info.type === 'flowchart' || info.type === 'graph';
      const seqSrc = isFlow ? flowchartToSequence(text) : null;
      const d = { src: text, seqSrc, view: seqSrc && flowToSeqEnabled() ? 'sequence' : 'original', ...info };
      const no = diagrams.push(d);
      return `<figure class="diagram" id="hinh-${no}" data-diagram="${no - 1}">
        <div class="diagram__frame"><div class="sk sk--block"></div></div>
        <figcaption>${captionHtml(no, d)}</figcaption>
      </figure>\n`;
    }
    let body;
    if (language && hljs.getLanguage(language)) body = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    else body = escapeHtml(text);
    const cls = `hljs${language ? ' language-' + escapeHtml(language) : ''}`;
    const lines = text.split('\n').length;
    if (lines < 2) return `<pre><code class="${cls}">${body}</code></pre>\n`;
    // Có số dòng: mỗi dòng một khối, số dòng bằng CSS counter (dòng dài tự xuống dòng vẫn không lệch số)
    return `<pre class="code-ln" style="--ln-digits:${Math.max(2, String(lines).length)}"><code class="${cls}">${numberedHtml(body)}</code></pre>\n`;
  };

  const baseTable = renderer.table.bind(renderer);
  renderer.table = function (token) {
    return `<div class="table-wrap">${baseTable(token)}</div>\n`;
  };

  return renderer;
}

// ---------- Flowchart -> sequence ----------
const FLOW2SEQ_KEY = 'convertsrs-flow2seq';
function flowToSeqEnabled() {
  return localStorage.getItem(FLOW2SEQ_KEY) !== '0';
}
const diagramSrc = (d) => (d.view === 'sequence' && d.seqSrc ? d.seqSrc : d.src);
function diagramLabel(d) {
  if (d.caption) return d.caption;
  return d.view === 'sequence' && d.seqSrc ? 'Sơ đồ tuần tự' : d.typeLabel;
}
function captionHtml(no, d) {
  return `<span class="fig-no">Hình ${no}</span> — ${escapeHtml(diagramLabel(d))}`;
}

// ---------- Số dòng ----------
/** Tách HTML đã tô màu (hljs: chỉ có <span> và văn bản đã escape) thành từng dòng.
 *  Thẻ <span> kéo dài qua nhiều dòng (chuỗi / comment nhiều dòng) được đóng ở cuối dòng và mở lại ở dòng sau
 *  để mỗi dòng là HTML hợp lệ. */
function splitHtmlLines(html) {
  const lines = [];
  const stack = [];
  let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { stack.push(m[1]); cur += m[1]; }
    else if (m[2]) { stack.pop(); cur += m[2]; }
    else if (m[3]) { cur += '</span>'.repeat(stack.length); lines.push(cur); cur = stack.join(''); }
    else cur += m[4];
  }
  lines.push(cur);
  return lines;
}
/** HTML nhiều dòng -> các <span class="code-line"> (số dòng hiện bằng CSS counter, không bị copy theo) */
function numberedHtml(html) {
  return splitHtmlLines(html).map((l) => `<span class="code-line">${l}</span>`).join('');
}

// ---------- Nút sao chép trên khối mã ----------
const COPY_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
/** Bọc mỗi khối mã trong tài liệu (trừ sơ đồ) và thêm nút sao chép ở góc phải */
function addCodeCopyButtons(root) {
  for (const pre of $$('pre', root)) {
    if (pre.closest('.diagram')) continue;
    const wrap = document.createElement('div');
    wrap.className = 'code-block';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.title = 'Sao chép';
    btn.setAttribute('aria-label', 'Sao chép mã');
    btn.innerHTML = COPY_ICON;
    pre.replaceWith(wrap);
    wrap.append(pre, btn);
  }
}
/** Nội dung gốc của khối mã: khối có số dòng tách mỗi dòng thành một <span>, nên ghép lại bằng xuống dòng */
function codeText(pre) {
  const lines = $$('.code-line', pre);
  return lines.length ? lines.map((l) => l.textContent).join('\n') : pre.textContent;
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.code-copy');
  if (!btn) return;
  try {
    await navigator.clipboard.writeText(codeText(btn.parentElement.querySelector('pre')));
    btn.innerHTML = CHECK_ICON;
    btn.classList.add('is-done');
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.innerHTML = COPY_ICON; btn.classList.remove('is-done'); }, 1500);
  } catch {
    toast('Trình duyệt chặn ghi clipboard — hãy chọn và sao chép thủ công.', true);
  }
});

/** Gắn cột số dòng cho textarea: cuộn đồng bộ, tô đỏ dòng lỗi.
 *  Bắt cả khi nội dung được gán bằng code (ta.value = …) để không phải gọi cập nhật thủ công. */
function attachLineNumbers(ta) {
  const wrap = document.createElement('div');
  wrap.className = 'lnwrap';
  const gutter = document.createElement('div');
  gutter.className = 'lnwrap__gutter';
  gutter.setAttribute('aria-hidden', 'true');
  const nums = document.createElement('div');
  nums.className = 'lnwrap__nums';
  const mark = document.createElement('div');
  mark.className = 'lnwrap__err';
  mark.hidden = true;
  nums.append(mark);
  const text = document.createElement('div');
  nums.append(text);
  gutter.append(nums);
  ta.parentNode.insertBefore(wrap, ta);
  wrap.append(gutter, ta);
  ta.classList.add('lnwrap__input');
  ta.setAttribute('wrap', 'off'); // không tự xuống dòng để số dòng luôn khớp dòng thật

  let count = 0;
  let errLine = 0;
  const lineHeight = () => parseFloat(getComputedStyle(ta).lineHeight) || 20;
  const sync = () => { nums.style.transform = `translateY(${-ta.scrollTop}px)`; };
  const placeError = () => {
    mark.hidden = !errLine || errLine > count;
    if (!mark.hidden) {
      const lh = lineHeight();
      mark.style.top = `${parseFloat(getComputedStyle(nums).paddingTop) + (errLine - 1) * lh}px`;
      mark.style.height = `${lh}px`;
    }
    $$('.is-error', text).forEach((x) => x.classList.remove('is-error'));
  };
  const render = () => {
    const n = ta.value.split('\n').length;
    if (n !== count) {
      count = n;
      text.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
      wrap.style.setProperty('--ln-digits', String(Math.max(2, String(n).length)));
      placeError();
    }
    sync();
  };
  ta.addEventListener('input', render);
  ta.addEventListener('scroll', sync);
  const proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(ta, 'value', {
    get() { return proto.get.call(this); },
    set(v) { proto.set.call(this, v); render(); },
  });
  render();
  return {
    refresh: render,
    setError(line) { errLine = line || 0; placeError(); wrap.classList.toggle('has-error', !!errLine); },
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function htmlToText(html) {
  const d = document.createElement('div');
  d.innerHTML = DOMPurify.sanitize(html);
  return d.textContent.trim();
}

async function render() {
  const seq = ++state.renderSeq;
  const { body: rawBody, data } = splitFrontmatter(state.markdown.normalize('NFC'));
  const body = liftDiagramCaptions(rawBody);
  const headings = [];
  const diagrams = [];
  const html = marked.parse(body, {
    gfm: true,
    breaks: false,
    renderer: createRenderer(slugger(), headings, diagrams),
  });

  el.docBody.innerHTML = DOMPurify.sanitize(html, { ADD_ATTR: ['data-diagram'] });
  addCodeCopyButtons(el.docBody);
  state.headings = headings;
  state.title = data.title || (headings.find((h) => h.depth === 1) || headings[0] || {}).text || baseName(state.fileName) || 'Tài liệu';
  document.title = `${state.title} — convertSRS`;

  showDoc();
  buildToc(headings, diagrams);
  renderRaw();
  renderTxt();
  refreshT2jSources();
  setStatus(`${headings.length} mục · ${diagrams.length} sơ đồ · đang vẽ…`);

  // Vẽ lần lượt từng sơ đồ; bỏ dở nếu đã có lượt render mới
  state.diagrams = diagrams;
  lightSvgCache.clear();
  const theme = effectiveTheme();
  let errors = 0;
  for (const fig of $$('.diagram', el.docBody)) {
    if (seq !== state.renderSeq) return;
    const index = Number(fig.dataset.diagram);
    const d = diagrams[index];
    try {
      const svg = await renderDiagramSvg(d, theme);
      if (seq !== state.renderSeq) return;
      if (theme === 'light') lightSvgCache.set(cacheKey(index), svg);
      paintDiagram(fig, d, svg);
      await fitSequenceWidth(fig, d, theme);
    } catch (err) {
      if (seq !== state.renderSeq) return;
      errors++;
      fig.classList.add('diagram--error');
      $('.diagram__frame', fig).innerHTML = `<p class="diagram__error-msg">Lỗi cú pháp sơ đồ: ${escapeHtml(cleanMermaidError(err))}</p>
        <pre class="diagram__error-src"><code>${escapeHtml(d.src)}</code></pre>`;
    }
  }
  state.diagramErrors = errors;
  lastFrameWidth = $('.diagram__frame', el.docBody)?.clientWidth || 0;
  setStatus(`${headings.length} mục · ${diagrams.length} sơ đồ${errors ? ` · ${errors} sơ đồ lỗi` : ''}`, errors > 0);
}

// Vẽ theo chế độ xem; nếu bản chuyển sang sequence lỗi thì bỏ chuyển đổi, vẽ bản gốc
async function renderDiagramSvg(d, theme) {
  try {
    return await renderMermaid(diagramSrc(d), theme);
  } catch (err) {
    if (diagramSrc(d) === d.src) throw err;
    console.warn('Không vẽ được bản sequence, dùng sơ đồ gốc:', err);
    d.seqSrc = null;
    d.view = 'original';
    return renderMermaid(d.src, theme);
  }
}

function prepareSvg(svgEl, fig, d) {
  svgEl.removeAttribute('height');
  // Không phóng to sơ đồ nhỏ quá kích thước gốc
  const vbw = svgEl.viewBox.baseVal?.width;
  if (vbw) svgEl.style.maxWidth = `${Math.ceil(vbw)}px`;
  svgEl.setAttribute('role', 'img');
  svgEl.setAttribute('aria-label', `Hình ${Number(fig.dataset.diagram) + 1}: ${diagramLabel(d)}`);
  return svgEl;
}

// ---------- Màu tác giả tự đặt trong sơ đồ khi xem ở giao diện tối ----------
// rect rgb(245,245,245) / box rgb(...) trong sequence, style/classDef fill:#fff trong flowchart
// giữ nguyên màu sáng dù theme tối -> chữ sáng trên nền sáng không đọc được.
// Chỉ đổi khi hiển thị: nền sáng -> tông tối cùng sắc độ, chữ tối -> tông sáng. PDF/ảnh giữ màu gốc.
const colorCtx = document.createElement('canvas').getContext('2d');
function parseColor(str) {
  const v = String(str || '').replace(/!important/i, '').trim();
  if (!v || v === 'none' || v === 'transparent' || v.startsWith('url(')) return null;
  colorCtx.fillStyle = '#010203';
  colorCtx.fillStyle = v;
  const out = colorCtx.fillStyle;
  if (out === '#010203' && !/^#010203$/i.test(v)) return null; // màu không hợp lệ
  let m = out.match(/^#([0-9a-f]{6})$/i);
  if (m) { const n = parseInt(m[1], 16); return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 }; }
  m = out.match(/^rgba?\(([^)]+)\)$/);
  if (m) { const [r, g, b, a = 1] = m[1].split(',').map(Number); return { r, g, b, a }; }
  return null;
}
function rgbToHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h, s, l) {
  if (!s) return [l, l, l].map((x) => Math.round(x * 255));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((x) => Math.round(x * 255));
}
function darkVariant(str, kind) {
  const c = parseColor(str);
  if (!c || c.a === 0) return null;
  const [h, s, l] = rgbToHsl(c);
  let nl;
  if (kind === 'bg' && l > 0.55) nl = 0.12 + (1 - l) * 0.3; // nền sáng -> tối, giữ sắc độ
  else if (kind === 'text' && l < 0.45) nl = 0.86; // chữ tối -> sáng
  else return null;
  const [r, g, b] = hslToRgb(h, Math.min(s, kind === 'bg' ? 0.4 : 0.5), nl);
  return c.a < 1 ? `rgba(${r}, ${g}, ${b}, ${c.a})` : `rgb(${r}, ${g}, ${b})`;
}
function adaptDarkSvg(svgEl, src = '') {
  // classDef: màu nằm trong khối <style> của SVG (".ten>*{fill:…}", ".ten tspan{fill:…}").
  // Chỉ sửa luật của các class tác giả khai báo, không đụng màu theme (mũi tên, đường nối…)
  const classNames = [...src.matchAll(/^\s*classDef\s+([\w-]+(?:\s*,\s*[\w-]+)*)/gm)].flatMap((m) => m[1].split(/\s*,\s*/));
  if (classNames.length) {
    const classRe = new RegExp(`\\.(?:${classNames.map((c) => c.replace(/[-]/g, '\\$&')).join('|')})(?![\\w-])`);
    for (const st of svgEl.querySelectorAll('style')) {
      st.textContent = st.textContent.replace(/([^{}]+)\{([^{}]*)\}/g, (rule, sel, decls) => {
        if (!classRe.test(sel)) return rule;
        const textSel = /\b(tspan|text|span|p|label)\b/.test(sel);
        const out = decls.replace(/(fill|color)\s*:\s*([^;!]+)(\s*!important)?/gi, (m, prop, val, imp = '') => {
          const kind = prop.toLowerCase() === 'color' || textSel ? 'text' : 'bg';
          const v = darkVariant(val, kind);
          return v ? `${prop}:${v}${imp}` : m;
        });
        return `${sel}{${out}}`;
      });
    }
  }
  // Khối rect / box của sequence: màu nằm ở thuộc tính fill
  for (const el of svgEl.querySelectorAll('rect.rect[fill]')) {
    const v = darkVariant(el.getAttribute('fill'), 'bg');
    if (v) el.setAttribute('fill', v);
  }
  // style / classDef / linkStyle trong flowchart: màu nằm trong style nội tuyến
  for (const el of svgEl.querySelectorAll('[style*="fill"], [style*="color"]')) {
    const isText = /^(text|tspan|span|div|p)$/i.test(el.tagName);
    for (const prop of isText ? ['fill', 'color'] : ['fill']) {
      const m = el.getAttribute('style').match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i'));
      if (!m) continue;
      const v = darkVariant(m[1], isText ? 'text' : 'bg');
      if (v) el.style.setProperty(prop, v, 'important');
    }
  }
}

// ---------- Tô màu khung alt / opt / loop / par lồng nhau theo tầng ----------
// Mỗi khung là một <g> chứa viền (.loopLine), nhãn góc (.labelBox/.labelText) và tiêu đề
// điều kiện (.loopText/.sectionTitle). Độ lồng = số khung khác bao quanh nó.
const FRAME_COLORS = {
  light: ['#2B6CB0', '#B7791F', '#0F766E', '#B83280'],
  dark: ['#6AA5E0', '#E3B341', '#4FC3B5', '#E58BB0'],
};
function colorizeFrames(svgEl, theme) {
  if (svgEl.getAttribute('aria-roledescription') !== 'sequence') return;
  const groups = [...new Set([...svgEl.querySelectorAll('.loopLine')].map((l) => l.parentElement))];
  const boxes = groups.map((g) => {
    const xs = [];
    const ys = [];
    for (const l of g.querySelectorAll('.loopLine')) {
      xs.push(+l.getAttribute('x1'), +l.getAttribute('x2'));
      ys.push(+l.getAttribute('y1'), +l.getAttribute('y2'));
    }
    return { g, x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
  });
  const palette = FRAME_COLORS[theme] || FRAME_COLORS.light;
  const set = (el, prop, val) => el.style.setProperty(prop, val, 'important');
  for (const b of boxes) {
    const depth = boxes.filter((o) => o !== b && o.x1 <= b.x1 + 0.5 && o.x2 >= b.x2 - 0.5 && o.y1 <= b.y1 + 0.5 && o.y2 >= b.y2 - 0.5).length;
    const color = palette[depth % palette.length];
    for (const l of b.g.querySelectorAll('.loopLine')) {
      // Viền ngoài đậm, đường phân cách else mảnh hơn
      const edge = [b.y1, b.y2].includes(+l.getAttribute('y1')) && l.getAttribute('y1') === l.getAttribute('y2')
        || [b.x1, b.x2].includes(+l.getAttribute('x1')) && l.getAttribute('x1') === l.getAttribute('x2');
      set(l, 'stroke', color);
      set(l, 'stroke-width', edge ? '1.6px' : '1px');
      set(l, 'stroke-dasharray', edge ? '5 3' : '2 3');
    }
    for (const box of b.g.querySelectorAll('.labelBox')) {
      set(box, 'stroke', color);
      set(box, 'fill', color);
      set(box, 'fill-opacity', theme === 'dark' ? '0.28' : '0.14');
    }
    for (const t of b.g.querySelectorAll('.labelText, .labelText tspan, .loopText, .loopText tspan, .sectionTitle, .sectionTitle tspan')) {
      set(t, 'fill', color);
      set(t, 'font-weight', '600');
    }
  }
}

function paintDiagram(fig, d, svg) {
  const frame = $('.diagram__frame', fig);
  $('figcaption', fig).innerHTML = captionHtml(Number(fig.dataset.diagram) + 1, d);
  frame.innerHTML = svg;
  prepareSvg($('svg', frame), fig, d);
  if (effectiveTheme() === 'dark') adaptDarkSvg($('svg', frame), diagramSrc(d));
  colorizeFrames($('svg', frame), effectiveTheme());
  frame.append(diagramTools(fig, d));
}

// ---------- Giãn sequence diagram cho vừa khung ----------
// Sequence hẹp hơn khung thì vẽ lại với khoảng cách cột lớn hơn để trải hết bề ngang, cỡ chữ giữ nguyên.
// Chỉ áp dụng cho bản xem trên web; PDF / ảnh dùng bản gốc (vừa khổ A4).
const SEQ_DEFAULT_MARGIN = MERMAID_BASE.sequence.actorMargin;
const INIT_RE = /%%\{\s*init\s*:\s*(\{.*\})\s*\}%%/;
function widenSequenceSrc(src, extra) {
  const m = src.match(INIT_RE);
  if (m) {
    let cfg;
    try { cfg = JSON.parse(m[1]); } catch { return null; } // directive viết tay không phải JSON chuẩn: bỏ qua
    cfg.sequence = { ...cfg.sequence };
    cfg.sequence.actorMargin = Math.round((cfg.sequence.actorMargin ?? SEQ_DEFAULT_MARGIN) + extra);
    return src.replace(INIT_RE, `%%{init: ${JSON.stringify(cfg)}}%%`);
  }
  if (src.includes('%%{')) return null;
  const init = JSON.stringify({ sequence: { actorMargin: Math.round(SEQ_DEFAULT_MARGIN + extra) } });
  return src.replace(/^(\s*sequenceDiagram)/m, `%%{init: ${init}}%%\n$1`);
}

// Vẽ lại sequence với khoảng cách cột lớn hơn để bề rộng gốc đạt `target` (px); null nếu không giãn được
async function widenedSequenceSvg(d, theme, natural, target, actors) {
  if (!natural || actors < 2 || natural >= target * 0.92) return null;
  let extra = (target - natural) / (actors - 1);
  let wide = null;
  // Nhãn dài có thể làm một số khoảng cột tự nới thêm -> thử lại 1 lần nếu vượt khung
  for (let attempt = 0; attempt < 2; attempt++) {
    const src = widenSequenceSrc(diagramSrc(d), extra);
    if (!src) return null;
    const svgText = await renderMermaid(src, theme);
    const w = Number(svgText.match(/viewBox="[\d.\-]+ [\d.\-]+ ([\d.]+)/)?.[1]);
    wide = svgText;
    if (!w || w <= target * 1.02) break;
    extra = Math.max(0, extra - (w - target) / (actors - 1));
  }
  return wide;
}

async function fitSequenceWidth(fig, d, theme) {
  const frame = $('.diagram__frame', fig);
  const svg = $('svg', frame);
  if (!svg || svg.getAttribute('aria-roledescription') !== 'sequence') return;
  const cs = getComputedStyle(frame);
  const avail = frame.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4;
  try {
    const wide = await widenedSequenceSvg(d, theme, svg.viewBox.baseVal?.width, avail, svg.querySelectorAll('.actor-top').length);
    if (!wide || !fig.isConnected || $('svg', frame) !== svg) return; // đã được vẽ lại trong lúc chờ
    paintDiagram(fig, d, wide);
  } catch { /* giữ bản gốc */ }
}

// ---------- Sơ đồ trong PDF ----------
// Vùng in (px, 96dpi) cho khung sơ đồ theo khổ giấy / hướng; khớp lề và CSS in trong lib/pdf.js, document.css
const PAGE_MM = { A4: [210, 297], Letter: [215.9, 279.4] };
function pdfDiagramBox(options) {
  let [w, h] = PAGE_MM[options.format] || PAGE_MM.A4;
  if (options.landscape) [w, h] = [h, w];
  const px = (mm) => (mm * 96) / 25.4;
  return {
    width: Math.floor(px(w - 32) - 28), // lề trái/phải 16mm, đệm + viền khung sơ đồ
    height: Math.floor(px(h - 36 - 40)), // lề trên/dưới 18mm, chừa chỗ chú thích + khoảng cách
  };
}
async function pdfSvgElement(fig, box) {
  const index = Number(fig.dataset.diagram);
  const d = state.diagrams[index];
  const parse = (text) => { const div = document.createElement('div'); div.innerHTML = text; return $('svg', div); };
  let el = parse(await lightSvg(index));
  // Sequence: giãn cột như trên web. Hình cao sẽ bị thu theo chiều cao trang, nên giãn rộng hơn
  // tương ứng để sau khi thu vẫn trải kín bề ngang (không còn dải trống hai bên)
  if (el.getAttribute('aria-roledescription') === 'sequence') {
    const vb = el.viewBox.baseVal;
    const shrink = Math.min(1, box.height / vb.height);
    try {
      const wide = await widenedSequenceSvg(d, 'light', vb.width, box.width / shrink, el.querySelectorAll('.actor-top').length);
      if (wide) el = parse(wide);
    } catch { /* giữ bản gốc */ }
  }
  prepareSvg(el, fig, d);
  colorizeFrames(el, 'light');
  // Kích thước đúng bằng phần hình: vừa vùng in, không phóng to quá kích thước gốc (giống trên web)
  const vb = el.viewBox.baseVal;
  const scale = Math.min(1, box.width / vb.width, box.height / vb.height);
  el.setAttribute('width', Math.round(vb.width * scale));
  el.setAttribute('height', Math.round(vb.height * scale));
  el.style.maxWidth = 'none';
  return el;
}

// Đổi kích thước cửa sổ: tính lại độ giãn của sơ đồ
let resizeTimer;
let lastFrameWidth = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const frame = $('.diagram__frame', el.docBody);
    if (!frame || el.doc.hidden) return;
    if (Math.abs(frame.clientWidth - lastFrameWidth) < 40) return;
    lastFrameWidth = frame.clientWidth;
    repaintDiagrams();
  }, 300);
});

// Bản sáng của sơ đồ dùng cho PDF / in / tải SVG, PNG — tài liệu xuất ra luôn nền sáng
const lightSvgCache = new Map();
const cacheKey = (index) => `${index}:${state.diagrams[index].view}`;
async function lightSvg(index) {
  const d = state.diagrams[index];
  if (!lightSvgCache.has(cacheKey(index))) {
    const svg = await renderDiagramSvg(d, 'light');
    lightSvgCache.set(cacheKey(index), svg);
  }
  return lightSvgCache.get(cacheKey(index));
}
async function lightSvgElement(fig) {
  const index = Number(fig.dataset.diagram);
  const box = document.createElement('div');
  box.innerHTML = await lightSvg(index);
  const svgEl = prepareSvg($('svg', box), fig, state.diagrams[index]);
  colorizeFrames(svgEl, 'light'); // PDF / ảnh: dùng bảng màu sáng
  return svgEl;
}

// Đổi theme: vẽ lại sơ đồ tại chỗ (không dựng lại cả tài liệu để giữ vị trí cuộn)
async function repaintDiagrams(figs = $$('.diagram:not(.diagram--error)', el.docBody)) {
  if (!state.diagrams?.length) return;
  const seq = state.renderSeq;
  const theme = effectiveTheme();
  for (const fig of figs) {
    if (seq !== state.renderSeq) return;
    const index = Number(fig.dataset.diagram);
    try {
      const svg = theme === 'light' ? await lightSvg(index) : await renderDiagramSvg(state.diagrams[index], theme);
      if (seq !== state.renderSeq) return;
      paintDiagram(fig, state.diagrams[index], svg);
      await fitSequenceWidth(fig, state.diagrams[index], theme);
    } catch { /* sơ đồ đã vẽ được ở lượt đầu, bỏ qua */ }
  }
}

// Đổi giữa dạng sequence và dạng gốc (một hình hoặc toàn bộ)
async function setDiagramView(figs, view) {
  for (const fig of figs) {
    const d = state.diagrams[Number(fig.dataset.diagram)];
    if (d?.seqSrc) d.view = view;
  }
  buildToc(state.headings, state.diagrams);
  await repaintDiagrams(figs);
}

function cleanMermaidError(err) {
  return String(err?.message || err).split('\n').slice(0, 4).join('\n');
}

function diagramTools(fig, d) {
  const box = document.createElement('div');
  box.className = 'diagram__tools';
  const no = Number(fig.dataset.diagram) + 1;
  const name = `${baseName(state.fileName) || 'so-do'}-hinh-${no}`;
  const mk = (label, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn--ghost';
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  };
  if (d.seqSrc) {
    const toSeq = d.view !== 'sequence';
    const b = mk(toSeq ? 'Dạng sequence' : 'Dạng gốc', () => setDiagramView([fig], toSeq ? 'sequence' : 'original'));
    b.title = toSeq ? 'Hiển thị flowchart này dưới dạng sequence diagram' : 'Xem lại flowchart gốc';
    box.append(b);
  }
  box.append(
    mk('Phóng to', () => openViewer(fig, `Hình ${no} — ${diagramLabel(d)}`)),
    mk('SVG', async () => downloadBlob(new Blob([await svgString(fig)], { type: 'image/svg+xml' }), `${name}.svg`)),
    mk('PNG', () => exportPng(fig, `${name}.png`)),
  );
  return box;
}

async function svgString(fig) {
  const svg = await lightSvgElement(fig);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const vb = svg.viewBox.baseVal;
  if (vb && vb.width) {
    svg.setAttribute('width', vb.width);
    svg.setAttribute('height', vb.height);
  }
  svg.style.removeProperty('max-width');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
}

async function exportPng(fig, name) {
  const src = await svgString(fig);
  const vb = $('.diagram__frame svg', fig).viewBox.baseVal;
  const scale = 2.5;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
  try {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vb.width * scale);
    canvas.height = Math.ceil(vb.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => (blob ? downloadBlob(blob, name) : toast('Trình duyệt không cho xuất PNG, hãy dùng SVG.', true)), 'image/png');
  } catch {
    toast('Không xuất được PNG, hãy dùng SVG.', true);
  }
}

// ---------- Mục lục ----------
let tocObserver = null;
function buildToc(headings, diagrams) {
  const shown = headings.filter((h) => h.depth <= 3);
  el.tocCount.textContent = shown.length ? String(shown.length) : '';
  if (!shown.length && !diagrams.length) {
    el.toc.innerHTML = '<p class="muted">Tài liệu không có tiêu đề.</p>';
    return;
  }
  const frag = document.createDocumentFragment();
  let i = 0;
  const link = (href, text, cls) => {
    const a = document.createElement('a');
    a.href = href;
    a.textContent = text;
    a.title = text;
    a.className = cls;
    a.style.setProperty('--i', Math.min(i++, 30));
    frag.append(a);
  };
  shown.forEach((h) => link(`#${h.id}`, h.text, `lvl-${h.depth}`));
  if (diagrams.length) {
    const t = document.createElement('p');
    t.className = 'panel__title toc__sub';
    t.textContent = 'Danh mục hình';
    frag.append(t);
    diagrams.forEach((d, n) => link(`#hinh-${n + 1}`, `Hình ${n + 1} · ${diagramLabel(d)}`, 'is-fig'));
  }
  el.toc.replaceChildren(frag);

  tocObserver?.disconnect();
  tocObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      $$('a.is-current', el.toc).forEach((a) => a.classList.remove('is-current'));
      const a = el.toc.querySelector(`a[href="#${CSS.escape(e.target.id)}"]`);
      if (!a) continue;
      a.classList.add('is-current');
      keepTocItemVisible(a);
    }
  }, { rootMargin: '-80px 0px -70% 0px' });
  $$('h1[id], h2[id], h3[id]', el.docBody).forEach((h) => tocObserver.observe(h));
}

// Cuộn tới cuối trang: tiêu đề cuối không lên được đỉnh màn hình -> đánh dấu mục cuối
window.addEventListener('scroll', () => {
  if (el.doc.hidden || innerHeight + scrollY < document.documentElement.scrollHeight - 4) return;
  const links = $$('a[href^="#"]:not(.is-fig)', el.toc);
  const last = links[links.length - 1];
  if (!last || last.classList.contains('is-current')) return;
  $$('a.is-current', el.toc).forEach((a) => a.classList.remove('is-current'));
  last.classList.add('is-current');
  keepTocItemVisible(last);
}, { passive: true });

// Giữ mục đang đọc trong vùng nhìn thấy của mục lục (chỉ cuộn khung mục lục, không cuộn trang);
// tạm dừng khi người dùng đang rê chuột / cuộn trong mục lục để không giật
let tocHover = false;
el.toc.addEventListener('pointerenter', () => { tocHover = true; });
el.toc.addEventListener('pointerleave', () => { tocHover = false; });
function keepTocItemVisible(a) {
  if (tocHover) return;
  const box = el.toc.getBoundingClientRect();
  const r = a.getBoundingClientRect();
  const margin = box.height * 0.25;
  if (r.top < box.top + margin || r.bottom > box.bottom - margin) {
    el.toc.scrollTo({ top: el.toc.scrollTop + (r.top - box.top) - box.height / 3, behavior: 'smooth' });
  }
}

el.toc.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  activateTab('preview');
  document.getElementById(decodeURIComponent(a.hash.slice(1)))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- Markdown gốc & TXT ----------
function renderRaw() {
  const lines = state.markdown.split(/\r?\n/);
  let inFence = false;
  const out = [];
  lines.forEach((line, n) => {
    const fence = /^\s*(```|~~~)/.test(line);
    let cls = '';
    if (fence || inFence) cls = ' is-fence';
    else if (/^#{1,6}\s/.test(line)) cls = ' hljs-section';
    if (fence) inFence = !inFence;
    out.push(`<span class="ln">${n + 1}</span><span class="lc${cls}">${escapeHtml(line) || ' '}</span>`);
  });
  el.rawView.innerHTML = `<div class="raw-lines">${out.join('')}</div>`;
}

function renderTxt() {
  el.txtPreview.textContent = toText(state.markdown, { lexer: marked.lexer });
}

el.optWrap.addEventListener('change', () => el.rawView.classList.toggle('is-wrap', el.optWrap.checked));
el.btnCopyRaw.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.markdown);
    toast('Đã sao chép nội dung Markdown.');
  } catch {
    toast('Trình duyệt không cho phép sao chép.', true);
  }
});
el.btnMd.addEventListener('click', () => {
  downloadBlob(new Blob([state.markdown], { type: 'text/markdown;charset=utf-8' }), `${baseName(state.fileName) || slugFile(state.title)}.md`);
});

// ---------- Nạp tài liệu ----------
function loadMarkdown(text, { name = '', source = 'file', size } = {}) {
  state.markdown = text.replace(/\r\n?/g, '\n');
  state.fileName = name;
  state.source = source;
  el.editor.value = state.markdown;

  el.fileLabel.hidden = false;
  el.fileName.textContent = name || (source === 'paste' ? 'Nội dung dán' : 'Tài liệu');
  const bytes = size ?? new Blob([state.markdown]).size;
  el.fileMeta.textContent = `${formatBytes(bytes)} · ${state.markdown.split('\n').length} dòng`;
  for (const b of [el.btnPdf, el.btnTxt, el.btnPrint, el.btnPdfMenu, el.btnMd, el.btnCopyRaw, el.btnDownload, el.btnMdTop]) b.disabled = false;
  setSourceExpanded(false);

  return render();
}

async function readFile(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) return toast('File lớn hơn 10 MB.', true);
  if (!/\.(md|markdown|mdown|mkd|txt)$/i.test(file.name) && file.type && !file.type.startsWith('text/')) {
    return toast('Chỉ hỗ trợ file Markdown (.md) hoặc văn bản.', true);
  }
  showSkeleton();
  const text = await file.text();
  await loadMarkdown(text, { name: file.name, size: file.size, source: 'file' });
  activateTab('preview');
}

el.fileInput.addEventListener('change', () => {
  readFile(el.fileInput.files[0]);
  el.fileInput.value = '';
});

// Kéo thả file vào bất kỳ vị trí nào trên trang: lớp phủ toàn trang báo vùng thả,
// bắt sự kiện ở pha capture để ô soạn thảo / ô dán không chèn đường dẫn file vào nội dung
const MD_FILE_RE = /\.(md|markdown|mdown|mkd|txt)$/i;
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
let dragDepth = 0;
function setDropActive(on) {
  el.dropOverlay.hidden = !on;
  el.dropzone.classList.toggle('is-over', on);
  document.body.classList.toggle('is-dragging', on);
}
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (++dragDepth === 1) setDropActive(true);
}, true);
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) { dragDepth = 0; setDropActive(false); }
}, true);
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return; // kéo chữ trong ô nhập: để trình duyệt xử lý bình thường
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
}, true);
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) {
    // Kéo chữ từ nơi khác vào vùng tài liệu (không phải ô nhập) -> mở như nội dung dán
    if (e.target.closest?.('textarea, input, [contenteditable]')) return;
    const text = e.dataTransfer?.getData('text/plain');
    if (text?.trim()) { e.preventDefault(); loadPasted(text); }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  dragDepth = 0;
  setDropActive(false);
  const files = Array.from(e.dataTransfer.files);
  const file = files.find((f) => MD_FILE_RE.test(f.name)) || files[0];
  if (!file) return;
  if (el.viewer.open) el.viewer.close();
  // Đang ở tab Mã hoá: file thả vào là dữ liệu cần băm / mã hoá, không phải tài liệu
  if (document.documentElement.dataset.app === 'crypto') return loadCryptoFile(files[0]);
  if (files.length > 1) toast(`Đã thả ${files.length} file — mở ${file.name}.`);
  readFile(file);
}, true);
// Kéo ra khỏi cửa sổ trình duyệt mà không thả
window.addEventListener('dragend', () => { dragDepth = 0; setDropActive(false); });

function loadPasted(text) {
  if (!text.trim()) return toast('Nội dung trống.', true);
  loadMarkdown(text, { source: 'paste' }).then(() => activateTab('preview'));
}

// Khối "Nguồn tài liệu": đầy đủ khi chưa có tài liệu, thu gọn còn hàng nút nhanh khi đã mở
// để nhường chiều cao cho mục lục
const sourceEls = { body: $('#sourceBody'), quick: $('#sourceQuick'), toggle: $('#btnSourceToggle') };
function setSourceExpanded(expanded) {
  const hasDoc = !!state.markdown;
  sourceEls.body.hidden = hasDoc && !expanded;
  sourceEls.quick.hidden = !hasDoc || expanded;
  sourceEls.toggle.hidden = !hasDoc;
  sourceEls.toggle.textContent = expanded ? 'Thu gọn' : 'Mở rộng';
  sourceEls.toggle.setAttribute('aria-expanded', String(expanded));
}
sourceEls.toggle.addEventListener('click', () => setSourceExpanded(sourceEls.body.hidden));
$('#btnQuickOpen').addEventListener('click', () => el.fileInput.click());
$('#btnQuickPaste').addEventListener('click', () => { setSourceExpanded(true); setSource('paste'); });

// Dán văn bản
function setSource(kind) {
  $$('.segmented__item[data-source]').forEach((b) => {
    const on = b.dataset.source === kind;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', String(on));
  });
  $$('[data-source-pane]').forEach((p) => { p.hidden = p.dataset.sourcePane !== kind; });
  if (kind === 'paste') el.pasteBox.focus();
}
$$('.segmented__item[data-source]').forEach((b) => b.addEventListener('click', () => setSource(b.dataset.source)));
$('#btnPasteOpen').addEventListener('click', () => loadPasted(el.pasteBox.value));
$('#btnClipboard').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    el.pasteBox.value = text;
    loadPasted(text);
  } catch {
    toast('Trình duyệt chặn đọc clipboard — hãy dán (Ctrl+V) vào ô bên trên.', true);
  }
});

// Ctrl+V ở bất kỳ đâu ngoài ô nhập liệu
document.addEventListener('paste', (e) => {
  if (e.target.closest('textarea, input, [contenteditable]')) return;
  if (document.documentElement.dataset.app !== 'srs') return;
  const text = e.clipboardData?.getData('text/plain');
  if (text && text.trim()) {
    e.preventDefault();
    el.pasteBox.value = text;
    loadPasted(text);
  }
});

$('#btnEmptyOpen').addEventListener('click', () => el.fileInput.click());
$('#btnEmptyPaste').addEventListener('click', () => setSource('paste'));
for (const id of ['#btnSample', '#btnEmptySample']) {
  $(id).addEventListener('click', async () => {
    showSkeleton();
    const res = await fetch('/samples/srs-mau.md');
    await loadMarkdown(await res.text(), { name: 'srs-mau.md', source: 'sample' });
    activateTab('preview');
  });
}

// Soạn trực tiếp
attachLineNumbers(el.editor);
let editTimer;
el.editor.addEventListener('input', () => {
  clearTimeout(editTimer);
  editTimer = setTimeout(() => {
    if (!el.editor.value.trim()) return;
    if (!state.markdown) {
      loadMarkdown(el.editor.value, { source: 'paste' });
      return;
    }
    state.markdown = el.editor.value;
    el.fileMeta.textContent = `${formatBytes(new Blob([state.markdown]).size)} · ${state.markdown.split('\n').length} dòng · đã sửa`;
    render();
  }, 450);
});

// ---------- Xuất file ----------
el.btnTxt.addEventListener('click', () => {
  const txt = toText(state.markdown, { lexer: marked.lexer }).replace(/\n/g, '\r\n');
  // BOM giúp Notepad cũ trên Windows nhận đúng UTF-8 tiếng Việt
  downloadBlob(new Blob(['﻿' + txt], { type: 'text/plain;charset=utf-8' }), `${baseName(state.fileName) || slugFile(state.title)}.txt`);
});

el.btnPdf.addEventListener('click', async () => {
  if (el.docBody.querySelector('.diagram .sk')) {
    return toast('Sơ đồ đang được vẽ, thử lại sau giây lát.');
  }
  const clone = el.docBody.cloneNode(true);
  $$('.diagram__tools, .code-copy', clone).forEach((n) => n.remove());
  // PDF luôn nền sáng; sơ đồ được vẽ lại vừa đúng vùng in của khổ giấy đã chọn
  const pdfOptions = { format: $('#optFormat').value, landscape: $('#optOrient').value === 'landscape' };
  const box = pdfDiagramBox(pdfOptions);
  for (const fig of $$('.diagram:not(.diagram--error)', clone)) {
    const frame = $('.diagram__frame', fig);
    frame.replaceChildren(await pdfSvgElement(fig, box));
  }

  const payload = JSON.stringify({
    html: clone.innerHTML,
    title: state.title,
    options: {
      format: $('#optFormat').value,
      landscape: $('#optOrient').value === 'landscape',
      cover: $('#optCover').checked,
      toc: $('#optToc').checked,
      pageNumbers: $('#optPageNo').checked,
    },
    meta: {
      fileName: state.fileName,
      exportedAt: new Date().toLocaleString('vi-VN', { dateStyle: 'long', timeStyle: 'short' }),
      headings: state.headings.filter((h) => h.depth <= 3),
    },
  });

  if (new Blob([payload]).size > PDF_BODY_LIMIT) {
    toast('Tài liệu quá lớn để tạo PDF trên máy chủ — chuyển sang in bằng trình duyệt (chọn "Lưu dưới dạng PDF").');
    return printFallback();
  }

  el.btnDownload.classList.add('is-busy');
  try {
    const res = await fetch('/api/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    downloadBlob(await res.blob(), `${baseName(state.fileName) || slugFile(state.title)}.pdf`);
    toast('Đã tạo PDF.');
  } catch (err) {
    console.error(err);
    toast(`Máy chủ không tạo được PDF (${err.message}). Chuyển sang in bằng trình duyệt.`, true);
    printFallback();
  } finally {
    el.btnDownload.classList.remove('is-busy');
  }
});

el.btnPrint.addEventListener('click', () => { closePrintMenu(); printFallback(); });
el.btnPdfMenu.addEventListener('click', () => { closePrintMenu(); el.btnPdf.click(); });

// ---------- Nút "Tải xuống": chọn định dạng .pdf / .txt / .md ----------
// Rê chuột (máy có chuột) hoặc bấm để mở danh sách; chọn xong thì đóng.
el.btnMdTop.addEventListener('click', () => el.btnMd.click());
function openDownloadMenu(focusFirst) {
  el.dlWrap.classList.add('is-open');
  el.btnDownload.setAttribute('aria-expanded', 'true');
  if (focusFirst) $('.dl-menu__item', el.dlWrap).focus();
}
function closeDownloadMenu() {
  el.dlWrap.classList.remove('is-open');
  el.btnDownload.setAttribute('aria-expanded', 'false');
}
el.btnDownload.addEventListener('click', (e) => {
  if (el.dlWrap.classList.contains('is-open')) return closeDownloadMenu();
  closePrintMenu();
  openDownloadMenu(e.detail === 0); // e.detail 0 = bấm bằng bàn phím
});
el.btnDownload.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); openDownloadMenu(true); }
});
$('#dlMenu').addEventListener('click', (e) => {
  if (!e.target.closest('.dl-menu__item')) return;
  closeDownloadMenu();
  // Ẩn menu ngay cả khi chuột vẫn nằm trên nó; rê ra ngoài thì hover hoạt động lại
  el.dlWrap.classList.add('is-suppressed');
});
el.dlWrap.addEventListener('pointerleave', () => el.dlWrap.classList.remove('is-suppressed'));
$('#dlMenu').addEventListener('keydown', (e) => {
  const items = $$('.dl-menu__item', el.dlWrap);
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  }
});
document.addEventListener('pointerdown', (e) => {
  if (el.dlWrap.classList.contains('is-open') && !e.target.closest('.dl-wrap')) closeDownloadMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && el.dlWrap.classList.contains('is-open')) { closeDownloadMenu(); el.btnDownload.focus(); }
});

// ---------- Menu tuỳ chọn in (nút máy in) ----------
const PDF_OPTS_KEY = 'convertsrs-pdf-options';
const PDF_OPT_FIELDS = { optFormat: 'value', optOrient: 'value', optCover: 'checked', optToc: 'checked', optPageNo: 'checked' };
try {
  const saved = JSON.parse(localStorage.getItem(PDF_OPTS_KEY) || '{}');
  for (const [id, prop] of Object.entries(PDF_OPT_FIELDS)) if (id in saved) $('#' + id)[prop] = saved[id];
} catch { /* bỏ qua dữ liệu hỏng */ }
el.printMenu.addEventListener('change', () => {
  const data = {};
  for (const [id, prop] of Object.entries(PDF_OPT_FIELDS)) data[id] = $('#' + id)[prop];
  localStorage.setItem(PDF_OPTS_KEY, JSON.stringify(data));
});

function openPrintMenu() {
  closeDownloadMenu();
  el.printMenu.hidden = false;
  el.btnPrintMenu.setAttribute('aria-expanded', 'true');
  el.btnPrintMenu.classList.add('is-active');
  $('#optFormat').focus();
}
function closePrintMenu() {
  if (el.printMenu.hidden) return;
  el.printMenu.hidden = true;
  el.btnPrintMenu.setAttribute('aria-expanded', 'false');
  el.btnPrintMenu.classList.remove('is-active');
}
el.btnPrintMenu.addEventListener('click', () => (el.printMenu.hidden ? openPrintMenu() : closePrintMenu()));
document.addEventListener('pointerdown', (e) => {
  if (!el.printMenu.hidden && !e.target.closest('.print-wrap')) closePrintMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !el.printMenu.hidden) { closePrintMenu(); el.btnPrintMenu.focus(); }
});

const optFlowSeq = $('#optFlowSeq');
optFlowSeq.checked = flowToSeqEnabled();
optFlowSeq.addEventListener('change', () => {
  localStorage.setItem(FLOW2SEQ_KEY, optFlowSeq.checked ? '1' : '0');
  setDiagramView($$('.diagram:not(.diagram--error)', el.docBody), optFlowSeq.checked ? 'sequence' : 'original');
});
async function printFallback() {
  activateTab('preview');
  // Bản in luôn nền sáng: ép tạm theme sáng, in xong trả lại theme đang dùng
  if (effectiveTheme() === 'dark') {
    themeOverride = 'light';
    await applyTheme();
    window.addEventListener('afterprint', () => { themeOverride = null; applyTheme(); }, { once: true });
  }
  setTimeout(() => window.print(), 150);
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- Hộp xem sơ đồ ----------
const viewer = { scale: 1, svg: null, w: 0, h: 0 };
function openViewer(fig, title) {
  const svg = $('.diagram__frame svg', fig).cloneNode(true);
  const vb = svg.viewBox.baseVal;
  viewer.w = vb.width || svg.getBoundingClientRect().width;
  viewer.h = vb.height || svg.getBoundingClientRect().height;
  svg.style.maxWidth = 'none';
  viewer.svg = svg;
  el.viewerStage.replaceChildren(svg);
  el.viewerTitle.textContent = title;
  el.viewer.showModal();
  fitViewer();
}
function setZoom(s) {
  viewer.scale = Math.min(6, Math.max(0.2, s));
  viewer.svg.setAttribute('width', viewer.w * viewer.scale);
  viewer.svg.setAttribute('height', viewer.h * viewer.scale);
  el.viewerZoom.textContent = Math.round(viewer.scale * 100) + '%';
}
function fitViewer() {
  const r = el.viewerStage.getBoundingClientRect();
  setZoom(Math.min((r.width - 64) / viewer.w, (r.height - 64) / viewer.h, 3));
}
$$('[data-zoom]', el.viewer).forEach((b) => b.addEventListener('click', () => {
  const z = Number(b.dataset.zoom);
  if (z === 0) fitViewer();
  else setZoom(viewer.scale * (z > 0 ? 1.25 : 0.8));
}));
$('#viewerClose').addEventListener('click', () => el.viewer.close());
el.viewer.addEventListener('click', (e) => { if (e.target === el.viewer) el.viewer.close(); });
el.viewerStage.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(viewer.scale * (e.deltaY < 0 ? 1.1 : 0.9));
}, { passive: false });
// Kéo để di chuyển
let pan = null;
el.viewerStage.addEventListener('pointerdown', (e) => {
  pan = { x: e.clientX, y: e.clientY, l: el.viewerStage.scrollLeft, t: el.viewerStage.scrollTop };
  el.viewerStage.classList.add('is-panning');
  el.viewerStage.setPointerCapture(e.pointerId);
});
el.viewerStage.addEventListener('pointermove', (e) => {
  if (!pan) return;
  el.viewerStage.scrollLeft = pan.l - (e.clientX - pan.x);
  el.viewerStage.scrollTop = pan.t - (e.clientY - pan.y);
});
el.viewerStage.addEventListener('pointerup', () => { pan = null; el.viewerStage.classList.remove('is-panning'); });

// ---------- Tabs & trạng thái ----------
// ---------- Ứng dụng: convertSRS / Text → JSON / Mã hoá ----------
// Menu trên cùng chọn ứng dụng; convertSRS có các tab con Đọc / Markdown gốc / Soạn / Bản TXT.
// Đường dẫn #json, #crypto mở thẳng ứng dụng tương ứng; mặc định là convertSRS.
const APPS = ['srs', 'json', 'crypto'];
let srsTab = 'preview';
function setApp(app, { updateHash = true } = {}) {
  if (!APPS.includes(app)) app = 'srs';
  document.documentElement.dataset.app = app;
  $$('.appnav__item').forEach((a) => {
    const on = a.dataset.app === app;
    a.classList.toggle('is-active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const pane = app === 'srs' ? srsTab : app;
  $$('.pane').forEach((p) => p.classList.toggle('is-active', p.dataset.pane === pane));
  if (updateHash) {
    const hash = app === 'srs' ? '' : `#${app}`;
    if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname + location.search);
  }
  if (app !== 'srs') window.scrollTo(0, 0);
}
function activateTab(name) {
  // "json" / "crypto" là ứng dụng riêng; các tab còn lại thuộc convertSRS
  if (APPS.includes(name) && name !== 'srs') return setApp(name);
  srsTab = name;
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('is-active', on);
    t.setAttribute('aria-selected', String(on));
  });
  setApp('srs');
}
$$('.appnav__item').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  setApp(a.dataset.app);
}));
window.addEventListener('hashchange', () => setApp(location.hash.slice(1) || 'srs', { updateHash: false }));
setApp(location.hash.slice(1) || 'srs', { updateHash: false });
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  activateTab(t.dataset.tab);
  if (t.dataset.tab === 'source') el.editor.focus();
}));

function showSkeleton() {
  el.empty.hidden = true;
  el.doc.hidden = true;
  el.skeleton.hidden = false;
}
function showDoc() {
  el.empty.hidden = true;
  el.skeleton.hidden = true;
  el.doc.hidden = false;
}
function setStatus(text, isError = false) {
  el.status.textContent = text;
  el.status.classList.toggle('is-error', isError);
}

let toastTimer;
function toast(msg, isError = false) {
  el.toast.textContent = msg;
  el.toast.classList.toggle('is-error', isError);
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, isError ? 6000 : 3200);
}

function baseName(name) {
  return (name || '').replace(/\.[^.]+$/, '');
}
function slugFile(text) {
  return (text || 'tai-lieu').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd')
    .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'tai-lieu';
}
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

applyTheme();

// ---------- Tab Text -> JSON ----------
const t2j = {
  input: $('#t2jInput'), output: $('#t2jOutput'), status: $('#t2jStatus'),
  format: $('#t2jFormat'), indent: $('#t2jIndent'), typed: $('#t2jTyped'), fromDoc: $('#t2jFromDoc'),
  copy: $('#t2jCopy'), download: $('#t2jDownload'), json: '',
};
const t2jLines = attachLineNumbers(t2j.input);
for (const [value, label] of Object.entries(T2J_FORMATS)) t2j.format.add(new Option(label, value));
// Thanh kéo giữa vùng nhập và kết quả: kéo / phím ← → để đổi độ rộng, nhấp đúp chia đều; nhớ tỉ lệ đã chọn
(() => {
  const grid = $('#t2jGrid');
  const split = $('#t2jSplit');
  const KEY = 'convertsrs.t2jSplit';
  const MIN = 0.15, MAX = 0.85;
  const apply = (r, save = true) => {
    r = Math.min(MAX, Math.max(MIN, r));
    grid.style.gridTemplateColumns = `minmax(0, ${r}fr) 0.75rem minmax(0, ${1 - r}fr)`;
    split.setAttribute('aria-valuenow', String(Math.round(r * 100)));
    split.dataset.ratio = r;
    if (save) try { localStorage.setItem(KEY, String(r)); } catch { /* chế độ riêng tư */ }
  };
  const saved = Number((() => { try { return localStorage.getItem(KEY); } catch { return null; } })());
  apply(saved > 0 && saved < 1 ? saved : 0.5, false);
  // Không preventDefault ở pointerdown (để còn sự kiện dblclick); chặn bôi đen chữ bằng html.is-resizing
  split.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    split.setPointerCapture(e.pointerId);
    split.classList.add('is-dragging');
    document.documentElement.classList.add('is-resizing');
    const box = grid.getBoundingClientRect();
    const move = (ev) => apply((ev.clientX - box.left) / box.width);
    const up = () => {
      split.classList.remove('is-dragging');
      document.documentElement.classList.remove('is-resizing');
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', up);
      split.removeEventListener('pointercancel', up);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up);
    split.addEventListener('pointercancel', up);
  });
  split.addEventListener('dblclick', () => apply(0.5));
  split.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.05;
    const r = Number(split.dataset.ratio) || 0.5;
    if (e.key === 'ArrowLeft') apply(r - step);
    else if (e.key === 'ArrowRight') apply(r + step);
    else if (e.key === 'Home') apply(MIN);
    else if (e.key === 'End') apply(MAX);
    else return;
    e.preventDefault();
  });
})();
const T2J_SAMPLE = `// Request
{ "email": "partner_email", "password": 'partner_password', clientId: "your_client_id",
  "expAccess": 3600, "expRefresh": 84600, }
// Response
{ "accessToken": "eyJhbGciOiJIUzI1NiIs...", "refreshToken": "refresh_token_string", "userId": "user_id_string" }`;

// Key dài (vd. cả dòng log làm key): đưa dấu mở { / [ của giá trị xuống dòng mới, lùi thêm 1 cấp.
// XML (XmlDoc) luôn xuống dòng sau key, in nguyên thẻ
const JSON_LONG_KEY = 40;
const breakAfterKey = (key, v) =>
  typeof key === 'string' && (v instanceof XmlDoc || (JSON.stringify(key).length > JSON_LONG_KEY &&
  v !== null && typeof v === 'object' && Object.keys(v).length > 0));
// Như JSON.stringify(value, null, ind) nhưng áp dụng quy tắc key dài ở trên (vẫn là JSON hợp lệ)
function prettyJson(value, ind) {
  const unit = typeof ind === 'number' ? ' '.repeat(ind) : ind;
  if (value instanceof XmlDoc) return value.format(unit);
  if (!ind) return JSON.stringify(value);
  const ser = (x, pad) => {
    if (x instanceof XmlDoc) return x.format(unit).replace(/\n/g, `\n${pad}`);
    if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null';
    const isArr = Array.isArray(x);
    const entries = isArr ? x.map((y, i) => [i, y]) : Object.entries(x).filter(([, y]) => y !== undefined);
    if (!entries.length) return isArr ? '[]' : '{}';
    const inner = pad + unit;
    const lines = entries.map(([k, y]) => {
      if (isArr) return inner + ser(y, inner);
      const kq = JSON.stringify(k);
      if (breakAfterKey(k, y)) return `${inner}${kq}:\n${inner}${unit}${ser(y, inner + unit)}`;
      return `${inner}${kq}: ${ser(y, inner)}`;
    });
    return `${isArr ? '[' : '{'}\n${lines.join(',\n')}\n${pad}${isArr ? ']' : '}'}`;
  };
  return ser(value, '');
}
// Log nhiều dòng: giữ từng dòng như log gốc, không bọc [ ] / { } ngoài cùng.
// Dòng không có JSON giữ nguyên văn bản; dòng có JSON -> "tiền tố": JSON (key dài thì JSON xuống dòng, lùi 1 cấp)
function prettyLog(records, ind) {
  const unit = typeof ind === 'number' ? ' '.repeat(ind) : ind;
  return records.flatMap((r) => (typeof r === 'string' ? [r] : Object.entries(r).map(([k, v]) => {
    const kq = JSON.stringify(k);
    if (ind && breakAfterKey(k, v)) return `${kq}:\n${unit}${prettyJson(v, ind).replace(/\n/g, `\n${unit}`)}`;
    return `${kq}: ${prettyJson(v, ind)}`;
  }))).join('\n');
}

function runT2j() {
  const text = t2j.input.value;
  t2j.json = '';
  t2j.records = null;
  t2j.output.classList.remove('is-error');
  t2j.status.classList.remove('is-error');
  $('#jtBar').hidden = true;
  t2jLines.setError(0);
  if (!text.trim()) {
    t2j.output.innerHTML = '<span class="muted">Kết quả hiện ở đây.</span>';
    t2j.status.textContent = '';
  } else {
    try {
      const { value, format, records } = convertToJson(text, { format: t2j.format.value, typed: t2j.typed.checked });
      const ind = t2j.indent.value === 'tab' ? '\t' : Number(t2j.indent.value);
      t2j.json = records ? prettyLog(records, ind) : prettyJson(value, ind);
      t2j.value = value;
      t2j.records = records;
      if (ind === 0 || !value || typeof value !== 'object') {
        // Thu gọn 1 dòng / giá trị đơn: hiện dạng văn bản
        t2jPlain();
        $('#jtBar').hidden = true;
      } else {
        renderJsonTree(value, ind === '\t' ? 4 : ind, records);
      }
      const count = records ? `${records.length} dòng log` : value instanceof XmlDoc ? '' : Array.isArray(value) ? `${value.length} phần tử` : value && typeof value === 'object' ? `${Object.keys(value).length} trường` : '';
      t2j.status.textContent = `${t2j.format.value === 'auto' ? 'nhận diện: ' : ''}${T2J_FORMATS[format]}${count ? ' · ' + count : ''}`;
    } catch (err) {
      t2j.output.classList.add('is-error');
      t2j.output.textContent = err.message;
      if (err.line) t2jLines.setError(err.line);
      t2j.status.textContent = 'lỗi';
      t2j.status.classList.add('is-error');
    }
  }
  t2j.copy.disabled = t2j.download.disabled = !t2j.json;
}
/** Kết quả dạng văn bản có số dòng (thu gọn 1 dòng / quá lớn để dựng cây) */
function t2jPlain() {
  const language = t2j.value instanceof XmlDoc ? 'xml' : 'json';
  t2j.output.innerHTML = `<div class="code-ln" style="--ln-digits:${Math.max(2, String(t2j.json.split('\n').length).length)}">${numberedHtml(keepWordsHtml(hljs.highlight(t2j.json, { language }).value))}</div>`;
}
// ---------- Ngắt dòng kết quả: tối đa 120 ký tự / dòng, chỉ xuống dòng ở khoảng trắng ----------
// CSS (white-space: pre-wrap + max-width 120ch) lo việc xuống dòng; trình duyệt mặc định còn ngắt sau "-", "/", "?"…
// nên mỗi cụm không có khoảng trắng chứa dấu câu (abc-def, a/b?c=1) được bọc trong span nowrap để không bị cắt đôi.
// Chỉ đổi phần hiển thị: nội dung sao chép / tải về (t2j.json) không có dấu xuống dòng thêm.
const LEAF_HANG = '2ch'; // dòng tiếp theo của một giá trị dài lùi vào 2 ký tự
const WORD_BREAKABLE_RE = /\S*[^\s\p{L}\p{N}]\S*/gu;
const hasBreakable = (s) => /\S[^\s\p{L}\p{N}]|[^\s\p{L}\p{N}]\S/u.test(s);
/** Bọc các cụm dễ bị ngắt trong các text node của cây (bỏ qua nút bấm) */
function keepWordsTogether(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('button') || !hasBreakable(n.data) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const m of n.data.matchAll(WORD_BREAKABLE_RE)) {
      if (m[0].length < 2) continue;
      if (m.index > at) frag.append(n.data.slice(at, m.index));
      const w = document.createElement('span');
      w.className = 'nobr';
      w.textContent = m[0];
      frag.append(w);
      at = m.index + m[0].length;
    }
    if (at < n.data.length) frag.append(n.data.slice(at));
    n.replaceWith(frag);
  }
}
/** Như trên cho HTML đã tô màu của hljs: chỉ xử lý phần chữ nằm ngoài thẻ (thực thể &quot;… không chứa khoảng trắng nên không bị tách) */
function keepWordsHtml(html) {
  return html.split(/(<[^>]*>)/).map((part, k) => (k % 2 || !hasBreakable(part) ? part
    : part.replace(WORD_BREAKABLE_RE, (w) => (w.length < 2 ? w : `<span class="nobr">${w}</span>`)))).join('');
}
// ---------- Cây JSON thu gọn được ----------
// Mỗi object / mảng là một .jt-node: dòng mở (nút ▾, key, dấu mở, tóm tắt khi thu gọn), các con, dòng đóng.
// Dựng bằng DOM (textContent), không chèn chuỗi người dùng dạng HTML.
const JT_MAX_NODES = 20000;
function renderJsonTree(value, indent, records) {
  let count = 0;
  let ln = 0; // số dòng tương ứng JSON.stringify(value, null, indent)
  const h = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const scalar = (v) => {
    if (v === null) return h('span', 'hljs-literal', 'null');
    if (typeof v === 'boolean') return h('span', 'hljs-literal', String(v));
    if (typeof v === 'number') return h('span', 'hljs-number', String(v));
    return h('span', 'hljs-string', JSON.stringify(v));
  };
  const pathText = (path) => '$' + path.map((p) => (typeof p === 'number' ? `[${p}]` : /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`)).join('');
  // XML: giữ nguyên thẻ; mỗi thẻ có thẻ con là một .jt-node thu gọn được, sao chép ra đúng đoạn XML đó
  const xmlHtml = (text, cls) => {
    const e = h('span', cls);
    e.innerHTML = hljs.highlight(text, { language: 'xml' }).value; // hljs đã escape nội dung
    return e;
  };
  const xmlLine = (text, lvl) => {
    const line = h('div', 'jt-line jt-leaf');
    line.dataset.ln = ++ln;
    line.style.paddingLeft = `calc(${lvl * indent}ch + ${LEAF_HANG})`;
    line.append(xmlHtml(text));
    return line;
  };
  const buildXmlEl = (el, path, depth, lvl) => {
    if (++count > JT_MAX_NODES) throw new Error('too-big');
    if (xmlIsInline(el)) return xmlLine(xmlCompact(el), lvl);
    const node = h('div', 'jt-node');
    node.dataset.depth = depth;
    node._path = path;
    node._value = new XmlDoc([], el);
    const line = h('div', 'jt-line');
    line.dataset.ln = ++ln;
    line.style.paddingLeft = `${lvl * indent}ch`;
    const tog = h('button', 'jt-tog', '▾');
    tog.type = 'button';
    tog.title = 'Thu gọn / mở rộng';
    tog.setAttribute('aria-label', 'Thu gọn / mở rộng');
    const kids = xmlBlockChildren(el);
    const actions = h('span', 'jt-actions');
    for (const [act, label] of [['focus', 'Tập trung'], ['copy', 'Sao chép']]) {
      const b = h('button', null, label);
      b.type = 'button';
      b.dataset.act = act;
      actions.append(b);
    }
    line.append(tog, xmlHtml(xmlOpenTag(el), 'jt-brace'), h('span', 'jt-summary', ` … </${el.name}>`),
      h('span', 'jt-count', `${kids.filter((c) => c.type === 'el').length} thẻ con`), actions);
    const children = h('div', 'jt-children');
    for (const c of kids) {
      children.append(c.type === 'el'
        ? buildXmlEl(c, [...path, c.name], depth + 1, lvl + 1)
        : xmlLine(c.type === 'text' ? c.raw.trim() : c.raw, lvl + 1));
    }
    const close = h('div', 'jt-line jt-close');
    close.dataset.ln = ++ln;
    close.style.paddingLeft = `${lvl * indent}ch`;
    close.append(xmlHtml(`</${el.name}>`));
    node.append(line, children, close);
    return node;
  };
  const buildXml = (doc, key, path, depth, lvl) => {
    const wrap = h('div', 'jt-xml');
    if (key !== undefined) {
      // "tiền tố log": ở dòng riêng, XML xuống dòng dưới và lùi thêm 1 cấp
      const keyLine = h('div', 'jt-line jt-leaf jt-keyline');
      keyLine.dataset.ln = ++ln;
      keyLine.style.paddingLeft = `calc(${lvl * indent}ch + ${LEAF_HANG})`;
      keyLine.append(h('span', 'hljs-attr', JSON.stringify(key)), h('span', null, ':'));
      wrap.append(keyLine);
      lvl++;
    }
    for (const p of doc.prolog) wrap.append(xmlLine(p, lvl));
    wrap.append(buildXmlEl(doc.root, [...path, doc.root.name], depth, lvl));
    return wrap;
  };
  // depth: cấp logic (thu gọn theo cấp); lvl: cấp thụt lề hiển thị (lớn hơn depth khi có key dài xuống dòng)
  const build = (v, key, path, depth, last, lvl = depth) => {
    if (v instanceof XmlDoc) return buildXml(v, key, path, depth, lvl);
    if (++count > JT_MAX_NODES) throw new Error('too-big');
    let pad = `${lvl * indent}ch`;
    const comma = last ? '' : ',';
    const keyEls = () => (key === undefined ? [] : [h('span', 'hljs-attr', typeof key === 'number' ? '' : JSON.stringify(key)), h('span', null, typeof key === 'number' ? '' : ': ')]);
    if (!v || typeof v !== 'object') {
      const line = h('div', 'jt-line jt-leaf');
      line.dataset.ln = ++ln;
      line.style.paddingLeft = `calc(${pad} + ${LEAF_HANG})`;
      line.append(...keyEls(), scalar(v), document.createTextNode(comma));
      return line;
    }
    const isArr = Array.isArray(v);
    const entries = isArr ? v.map((x, k) => [k, x]) : Object.entries(v);
    const node = h('div', 'jt-node');
    node.dataset.depth = depth;
    node._path = path;
    node._value = v;
    if (breakAfterKey(key, v)) {
      // Dòng riêng cho key dài, dấu mở xuống dòng dưới và lùi thêm 1 cấp
      const keyLine = h('div', 'jt-line jt-leaf jt-keyline');
      keyLine.dataset.ln = ++ln;
      keyLine.style.paddingLeft = `calc(${pad} + ${LEAF_HANG})`;
      keyLine.append(h('span', 'hljs-attr', JSON.stringify(key)), h('span', null, ':'));
      node.append(keyLine);
      key = undefined;
      lvl++;
      pad = `${lvl * indent}ch`;
    }
    const line = h('div', 'jt-line');
    line.dataset.ln = ++ln;
    line.style.paddingLeft = pad;
    const tog = h('button', 'jt-tog', '▾');
    tog.type = 'button';
    tog.title = 'Thu gọn / mở rộng';
    tog.setAttribute('aria-label', 'Thu gọn / mở rộng');
    // Màu cặp ngoặc theo cấp lồng (xoay vòng 3 màu) để dễ thấy phạm vi
    const bc = `jt-b${depth % 3}`;
    const open = h('span', `jt-brace ${bc}`, isArr ? '[' : '{');
    const summary = h('span', 'jt-summary', ' … ');
    summary.append(h('span', bc, isArr ? ']' : '}'));
    const openComma = h('span', 'jt-open-comma', comma);
    const countEl = h('span', 'jt-count', isArr ? `${entries.length} phần tử` : `${entries.length} trường`);
    const actions = h('span', 'jt-actions');
    const focusBtn = h('button', null, 'Tập trung');
    focusBtn.type = 'button';
    focusBtn.dataset.act = 'focus';
    const copyBtn = h('button', null, 'Sao chép');
    copyBtn.type = 'button';
    copyBtn.dataset.act = 'copy';
    actions.append(focusBtn, copyBtn);
    line.append(tog, ...keyEls(), open, summary, openComma, countEl, actions);
    const children = h('div', `jt-children ${bc}`);
    children.style.setProperty('--jt-guide', pad);
    entries.forEach(([k, x], idx) => children.append(build(x, isArr ? idx : k, [...path, k], depth + 1, idx === entries.length - 1, lvl + 1)));
    const close = h('div', 'jt-line jt-close');
    close.append(h('span', `jt-brace ${bc}`, isArr ? ']' : '}'), document.createTextNode(comma));
    close.dataset.ln = ++ln;
    close.style.paddingLeft = pad;
    if (!entries.length) {
      // Object / mảng rỗng: một dòng, không cần thu gọn
      tog.style.visibility = 'hidden';
      summary.remove();
      openComma.remove();
      countEl.remove();
      open.textContent = isArr ? '[]' : '{}';
      open.after(comma);
      ln--; // object / mảng rỗng chỉ chiếm 1 dòng
      node.append(line);
      return node;
    }
    node.append(line, children, close);
    return node;
  };
  let tree;
  try {
    tree = h('div', 'jt');
    if (records) {
      // Log nhiều dòng: dòng không có JSON giữ nguyên, dòng có JSON -> "tiền tố": cây JSON
      for (const r of records) {
        if (typeof r === 'string') {
          const raw = h('div', 'jt-line jt-leaf jt-raw', r);
          raw.style.paddingLeft = LEAF_HANG;
          raw.dataset.ln = ++ln;
          tree.append(raw);
        } else {
          for (const [k, v] of Object.entries(r)) tree.append(build(v, k, [k], 0, true));
        }
      }
    } else {
      tree.append(build(value, undefined, [], 0, true));
    }
    tree.style.setProperty('--ln-digits', String(Math.max(2, String(ln).length)));
    keepWordsTogether(tree);
  } catch {
    // JSON quá lớn: hiện dạng văn bản để không làm chậm trình duyệt
    t2jPlain();
    $('#jtBar').hidden = true;
    return;
  }
  tree._pathText = pathText;
  t2j.output.replaceChildren(tree);
  $('#jtBar').hidden = false;
  $('#jtLevel').value = '';
  setFocus(null);
}
const jtNodes = () => $$('.jt-node', t2j.output);
function setCollapsed(node, collapsed) {
  node.classList.toggle('is-collapsed', collapsed);
}
function setFocus(node) {
  $$('.jt-node.is-focus', t2j.output).forEach((n) => n.classList.remove('is-focus'));
  $('#jtFocus').hidden = !node;
  if (!node) return;
  // Thu gọn tất cả, chỉ mở đường dẫn tới phần tử và chính phần tử đó (các con trực tiếp hiện ra)
  for (const n of jtNodes()) setCollapsed(n, true);
  for (let p = node; p && p.classList?.contains('jt-node'); p = p.parentElement.closest('.jt-node')) setCollapsed(p, false);
  node.classList.add('is-focus');
  const tree = $('.jt', t2j.output);
  const path = node._path;
  $('#jtFocusPath').textContent = path.length ? tree._pathText(path).replace(/^\$\.?/, '$ › ').replace(/\.|(?=\[)/g, ' › ') : '$ (gốc)';
  node.scrollIntoView({ block: 'nearest' });
}
t2j.output.addEventListener('click', async (e) => {
  const node = e.target.closest('.jt-node');
  if (!node) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'focus') return setFocus(node);
  if (act === 'copy') {
    const ind = t2j.indent.value === 'tab' ? '\t' : Number(t2j.indent.value);
    try {
      await navigator.clipboard.writeText(prettyJson(node._value, ind));
      toast('Đã sao chép phần tử.');
    } catch {
      toast('Trình duyệt không cho phép sao chép.', true);
    }
    return;
  }
  if (e.target.closest('.jt-tog, .jt-summary, .jt-brace, .jt-count')) {
    setCollapsed(node, !node.classList.contains('is-collapsed'));
  }
});
$('#jtExpand').addEventListener('click', () => { jtNodes().forEach((n) => setCollapsed(n, false)); setFocus(null); $('#jtLevel').value = ''; });
$('#jtCollapse').addEventListener('click', () => {
  // Giữ gốc mở để còn thấy các phần tử cấp 1
  jtNodes().forEach((n) => setCollapsed(n, Number(n.dataset.depth) > 0));
  setFocus(null);
  $('#jtLevel').value = '';
});
$('#jtLevel').addEventListener('change', () => {
  const level = Number($('#jtLevel').value);
  if (!level) return;
  jtNodes().forEach((n) => setCollapsed(n, Number(n.dataset.depth) >= level));
  setFocus(null);
});
$('#jtUnfocus').addEventListener('click', () => { jtNodes().forEach((n) => setCollapsed(n, false)); setFocus(null); });

let t2jTimer;
t2j.input.addEventListener('input', () => { clearTimeout(t2jTimer); t2jTimer = setTimeout(runT2j, 250); });
for (const c of [t2j.format, t2j.indent, t2j.typed]) c.addEventListener('change', runT2j);
// Hiện dòng gốc: tắt ngắt dòng 120 ký tự của khung kết quả (chỉ đổi CSS, không dựng lại), nhớ lựa chọn
{
  const KEY = 'convertsrs.t2jRawLines';
  const box = $('#t2jRawLines');
  const apply = () => t2j.output.classList.toggle('is-raw-lines', box.checked);
  try { box.checked = localStorage.getItem(KEY) === '1'; } catch { /* chế độ riêng tư */ }
  apply();
  box.addEventListener('change', () => {
    apply();
    try { localStorage.setItem(KEY, box.checked ? '1' : '0'); } catch { /* chế độ riêng tư */ }
  });
}
// Tab trong ô nhập: chèn tab thay vì chuyển focus (dán dữ liệu TSV / thụt lề)
t2j.input.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || e.shiftKey) return;
  e.preventDefault();
  t2j.input.setRangeText('  ', t2j.input.selectionStart, t2j.input.selectionEnd, 'end');
  t2j.input.dispatchEvent(new Event('input'));
});
$('#t2jSample').addEventListener('click', () => { t2j.input.value = T2J_SAMPLE; runT2j(); });
$('#t2jClear').addEventListener('click', () => { t2j.input.value = ''; runT2j(); t2j.input.focus(); });
$('#t2jPaste').addEventListener('click', async () => {
  try {
    t2j.input.value = await navigator.clipboard.readText();
    runT2j();
  } catch {
    toast('Trình duyệt chặn đọc clipboard — hãy dán (Ctrl+V) vào ô bên trái.', true);
    t2j.input.focus();
  }
});
t2j.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(t2j.json);
    toast(t2j.value instanceof XmlDoc ? 'Đã sao chép XML.' : 'Đã sao chép JSON.');
  } catch {
    toast('Trình duyệt không cho phép sao chép.', true);
  }
});
t2j.download.addEventListener('click', () => {
  // Log nhiều dòng có giữ dòng văn bản gốc -> không phải JSON thuần, tải dạng .txt
  const ext = t2j.records ? 'txt' : t2j.value instanceof XmlDoc ? 'xml' : 'json';
  const name = `${baseName(state.fileName) || 'du-lieu'}.${ext}`;
  const mime = { json: 'application/json', xml: 'application/xml', txt: 'text/plain' }[ext];
  downloadBlob(new Blob([t2j.json + '\n'], { type: `${mime};charset=utf-8` }), name);
});

// "Lấy từ tài liệu": khối mã và bảng trong tài liệu đang mở
let t2jBlocks = [];
function refreshT2jSources() {
  t2jBlocks = [];
  if (state.markdown) {
    const walk = (tokens) => {
      for (const t of tokens) {
        if (t.type === 'code' && !/^mermaid/i.test(t.lang || '')) t2jBlocks.push({ kind: 'code', lang: (t.lang || '').trim(), text: t.text });
        else if (t.type === 'table') t2jBlocks.push({ kind: 'table', text: t.raw, head: t.header.map((h) => h.text).join(' | ') });
        if (t.tokens && t.type !== 'table') walk(t.tokens);
        if (t.items) t.items.forEach((it) => walk(it.tokens || []));
      }
    };
    walk(marked.lexer(splitFrontmatter(state.markdown).body));
  }
  t2j.fromDoc.replaceChildren(new Option(t2jBlocks.length ? '— Chọn khối mã / bảng —' : '— Tài liệu chưa có khối mã / bảng —', ''));
  let nc = 0;
  let nt = 0;
  t2jBlocks.forEach((b, k) => {
    // Dòng đầu tiên có chữ (bỏ qua dòng chỉ có dấu ngoặc / comment) để nhận ra khối mã
    const first = b.kind === 'code'
      ? (b.text.split('\n').find((l) => /[\p{L}\p{N}]/u.test(l) && !/^\s*\/\//.test(l)) || b.text.split('\n')[0]).trim()
      : b.head;
    const label = b.kind === 'code' ? `Khối mã ${++nc}${b.lang ? ` (${b.lang})` : ''} — ${first.trim()}` : `Bảng ${++nt} — ${first}`;
    t2j.fromDoc.add(new Option(label.length > 80 ? label.slice(0, 79) + '…' : label, String(k)));
  });
}
t2j.fromDoc.addEventListener('change', () => {
  const b = t2jBlocks[Number(t2j.fromDoc.value)];
  if (!b) return;
  t2j.input.value = b.text;
  t2j.format.value = 'auto';
  runT2j();
  t2j.fromDoc.value = '';
});

// ---------- Tab Mã hoá / Base64 ----------
const ct = {
  mode: 'hash', file: null, out: '', outBytes: null, seq: 0,
  input: $('#ctInput'), output: $('#ctOutput'), inInfo: $('#ctInInfo'), outInfo: $('#ctOutInfo'),
  algo: $('#ctAlgo'), fmt: $('#ctDigestFmt'), key: $('#ctKey'), urlSafe: $('#ctUrlSafe'), wrap: $('#ctWrap'),
  copy: $('#ctCopy'), use: $('#ctUse'), save: $('#ctSave'),
  totpDigits: $('#totpDigits'), totpPeriod: $('#totpPeriod'), totpAlgo: $('#totpAlgo'),
  qrLevel: $('#qrLevel'), qrSize: $('#qrSize'), qrBlob: null,
};
const fmtBytes = (n) => (n < 1024 ? `${n} byte` : formatBytes(n));

// Thư viện QR (bundle riêng public/vendor/qr.js) chỉ tải khi mở chế độ QR lần đầu.
// URL để trong biến để esbuild không gộp vào app.js.
const QR_LIB_URL = '/vendor/qr.js';
let qrLoading = null;
function loadQr() {
  qrLoading ??= import(QR_LIB_URL).catch((err) => {
    qrLoading = null; // cho phép thử lại
    throw new Error('Không tải được thư viện mã QR — kiểm tra mạng rồi thử lại.', { cause: err });
  });
  return qrLoading;
}
// Ảnh dán vào là data:image/…;base64,… -> bytes ảnh
function dataUrlImage(text) {
  const m = /^\s*data:(image\/[\w.+-]+);base64,([\s\S]+)$/i.exec(text);
  return m ? { type: m[1], bytes: base64ToBytes(m[2]) } : null;
}

async function runCrypto() {
  if (ct.mode === 'keygen' || ct.mode === 'pwgen') return;
  const seq = ++ct.seq;
  ct.out = '';
  ct.outBytes = null;
  ct.qrBlob = null;
  ct.output.classList.remove('is-error', 'is-binary', 'is-qr');
  ct.outInfo.classList.remove('is-error');
  ct.save.hidden = true;
  ct.copy.textContent = 'Sao chép';
  const data = ct.file ? ct.file.bytes : null;
  const text = ct.input.value;
  ct.inInfo.textContent = ct.file ? fmtBytes(ct.file.bytes.length) : text ? `${fmtBytes(utf8Bytes(text).length)} · ${[...text].length} ký tự` : '';
  if (!data && !text) {
    ct.output.innerHTML = '<span class="muted">Kết quả hiện ở đây.</span>';
    ct.outInfo.textContent = '';
  } else {
    try {
      if (ct.mode === 'hash') {
        const digest = await hashBytes(ct.algo.value, data || utf8Bytes(text), ct.key.value);
        if (seq !== ct.seq) return;
        ct.out = formatDigest(digest, ct.fmt.value);
        ct.outInfo.textContent = `${ct.key.value ? 'HMAC-' : ''}${ct.algo.value} · ${digest.length * 8} bit`;
        ct.output.textContent = ct.out;
      } else if (ct.mode === 'totp') {
        // Mỗi dòng một secret Base32 / otpauth://; dòng lỗi báo riêng, không làm hỏng các dòng khác
        const lines = (data ? utf8Text(data) ?? '' : text).split('\n').map((l) => l.trim()).filter(Boolean);
        const now = Date.now();
        const defaults = { digits: ct.totpDigits.value, period: ct.totpPeriod.value, algorithm: ct.totpAlgo.value };
        const results = await Promise.all(lines.map((l) => totp(l, { now, ...defaults }).then((r) => ({ r }), (e) => ({ e }))));
        if (seq !== ct.seq) return;
        if (!results.length) throw new Error('Nhập secret 2FA.');
        if (results.length === 1 && results[0].e) throw results[0].e;
        // Kết quả chỉ hiện mã hiện tại (mỗi dòng một mã, đúng thứ tự dòng nhập); dòng lỗi ghi lỗi
        ct.output.textContent = results.map(({ r, e }) => (r ? r.token : `lỗi: ${e.message}`)).join('\n');
        ct.out = results.map(({ r }) => r?.token ?? '').join('\n');
        const ok = results.find(({ r }) => r)?.r;
        ct.outInfo.textContent = ok ? `TOTP · ${ok.algorithm} · ${ok.digits} số · còn ${ok.remaining} s` : 'lỗi';
      } else if (ct.mode === 'qrenc') {
        const src = data ? utf8Text(data) : text;
        if (src == null) throw new Error('File không phải văn bản — mã QR chỉ tạo được từ văn bản / link.');
        if (!qrLoading) ct.output.innerHTML = '<span class="muted">Đang tải thư viện mã QR…</span>';
        const lib = await loadQr();
        if (seq !== ct.seq) return;
        const qr = lib.makeQr(src, ct.qrLevel.value);
        const canvas = lib.drawQr(qr, Number(ct.qrSize.value));
        canvas.className = 'ct-qr';
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Mã QR');
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (seq !== ct.seq) return;
        ct.out = src;
        ct.qrBlob = blob;
        ct.output.classList.add('is-qr');
        ct.output.replaceChildren(canvas);
        ct.copy.textContent = 'Sao chép ảnh';
        ct.save.hidden = false;
        ct.outInfo.textContent = `QR phiên bản ${qr.version} · mức ${qr.level} · ${canvas.width} px`;
      } else if (ct.mode === 'qrdec') {
        // Nguồn ảnh: file chọn / kéo thả / dán, hoặc chuỗi data:image/…;base64 trong ô nhập
        const img = data ? { bytes: data, type: ct.file.type } : dataUrlImage(text);
        if (!img) throw new Error('Chọn file, kéo thả hoặc dán (Ctrl+V) ảnh có mã QR.');
        if (!qrLoading) ct.output.innerHTML = '<span class="muted">Đang tải thư viện mã QR…</span>';
        const lib = await loadQr();
        if (seq !== ct.seq) return;
        const hit = await lib.readQr(img.bytes, img.type);
        if (seq !== ct.seq) return;
        if (!hit) throw new Error('Không tìm thấy mã QR trong ảnh. Thử ảnh rõ hơn, cắt sát vùng mã hoặc chụp thẳng.');
        ct.out = hit.text;
        ct.output.textContent = hit.text || '(mã QR rỗng)';
        ct.outInfo.textContent = `QR phiên bản ${hit.version} · ${[...hit.text].length} ký tự · ${fmtBytes(hit.bytes.length)}`;
      } else if (ct.mode === 'b64enc') {
        ct.out = bytesToBase64(data || utf8Bytes(text), { urlSafe: ct.urlSafe.checked, wrap: ct.wrap.checked });
        ct.outInfo.textContent = `${ct.urlSafe.checked ? 'Base64URL' : 'Base64'} · ${ct.out.replace(/\n/g, '').length} ký tự`;
        ct.output.textContent = ct.out;
      } else {
        const src = data ? utf8Text(data) : text;
        if (src == null) throw new Error('File không phải văn bản Base64.');
        const jwt = decodeJwt(src);
        if (jwt) {
          // JWT: giải riêng header / payload (Base64URL), chữ ký giữ nguyên — không kiểm tra chữ ký
          const fmtTime = (d) => d.toLocaleString('vi-VN', { hour12: false });
          const lines = ['// Header', JSON.stringify(jwt.header, null, 2), '', '// Payload',
            jwt.payloadText ?? JSON.stringify(jwt.payload, null, 2)];
          if (jwt.times.length) {
            lines.push('', '// Thời gian (giờ máy)');
            for (const [k, d] of jwt.times) lines.push(`${k.padEnd(4)} = ${fmtTime(d)}`);
          }
          lines.push('', `// Chữ ký (${jwt.header.alg}, chưa kiểm tra)`, jwt.signature || '(không có — JWT không ký)');
          ct.out = lines.join('\n');
          ct.output.textContent = ct.out;
          const exp = jwt.times.find(([k]) => k === 'exp')?.[1];
          const left = exp ? exp - Date.now() : null;
          const expText = left == null ? '' : left <= 0 ? ' · đã hết hạn' : ` · còn hạn ${left < 3600e3 ? Math.ceil(left / 60e3) + ' phút' : left < 86400e3 ? Math.floor(left / 3600e3) + ' giờ' : Math.floor(left / 86400e3) + ' ngày'}`;
          ct.outInfo.textContent = `JWT · ${jwt.header.alg}${expText}`;
          ct.copy.disabled = false;
          ct.use.disabled = false;
          return;
        }
        const bytes = base64ToBytes(src);
        const decoded = utf8Text(bytes);
        ct.outBytes = bytes;
        ct.save.hidden = false;
        if (decoded != null) {
          ct.out = decoded;
          ct.output.textContent = decoded;
          ct.outInfo.textContent = `văn bản UTF-8 · ${fmtBytes(bytes.length)}`;
        } else {
          // Dữ liệu nhị phân (ảnh, file nén…): hiện hex, cho tải về
          ct.out = toHexString(bytes);
          ct.output.classList.add('is-binary');
          ct.output.textContent = hexDump(bytes);
          ct.outInfo.textContent = `dữ liệu nhị phân${sniffType(bytes) ? ' (' + sniffType(bytes) + ')' : ''} · ${fmtBytes(bytes.length)} — bấm "Tải file"`;
        }
      }
    } catch (err) {
      if (seq !== ct.seq) return;
      ct.output.classList.add('is-error');
      ct.output.textContent = err.message;
      ct.outInfo.textContent = 'lỗi';
      ct.outInfo.classList.add('is-error');
    }
  }
  ct.copy.disabled = !ct.out;
  ct.use.disabled = !ct.out || ct.output.classList.contains('is-binary') || ct.mode === 'totp';
}
// Mã 2FA đổi theo thời gian: cập nhật mỗi giây khi đang mở chế độ TOTP
setInterval(() => {
  if (ct.mode === 'totp' && document.documentElement.dataset.app === 'crypto' && !document.hidden && (ct.input.value.trim() || ct.file)) runCrypto();
}, 1000);
const toHexString = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
// Nhận dạng vài loại file phổ biến theo chữ ký đầu file (để đặt đuôi khi tải về)
function sniffType(b) {
  const sig = (...xs) => xs.every((x, i) => b[i] === x);
  if (sig(0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (sig(0xff, 0xd8, 0xff)) return 'jpg';
  if (sig(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (sig(0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (sig(0x50, 0x4b, 0x03, 0x04)) return 'zip';
  if (sig(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45) return 'webp';
  return '';
}

function setCryptoMode(mode) {
  // Ảnh dùng để đọc mã QR không có nghĩa khi tạo mã QR -> quay về ô văn bản
  if (mode === 'qrenc' && ct.file?.type?.startsWith('image/')) clearCryptoFile();
  ct.mode = mode;
  $$('[data-ct-mode]').forEach((b) => {
    const on = b.dataset.ctMode === mode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', String(on));
  });
  $$('[data-ct-for]').forEach((e) => { e.hidden = !e.dataset.ctFor.split(' ').includes(mode); });
  ct.input.placeholder = mode === 'b64dec' ? 'Dán chuỗi Base64 cần giải mã…'
    : mode === 'qrenc' ? 'Nhập văn bản hoặc link cần tạo mã QR…'
    : mode === 'qrdec' ? 'Bấm "Chọn file…", kéo thả hoặc dán (Ctrl+V) ảnh có mã QR vào đây.\nCũng nhận chuỗi data:image/png;base64,…'
    : mode === 'totp' ? 'Dán secret 2FA (Base32, vd. JBSWY3DPEHPK3PXP) hoặc otpauth://totp/…\nMỗi dòng một tài khoản.'
    : 'Nhập hoặc dán văn bản cần xử lý…';
  if (mode === 'pwgen' && !pw.value) makePassword();
  runCrypto();
}
$$('[data-ct-mode]').forEach((b) => b.addEventListener('click', () => setCryptoMode(b.dataset.ctMode)));
let ctTimer;
const ctLater = () => { clearTimeout(ctTimer); ctTimer = setTimeout(runCrypto, 150); };
ct.input.addEventListener('input', ctLater);
ct.key.addEventListener('input', ctLater);
for (const c of [ct.algo, ct.fmt, ct.urlSafe, ct.wrap, ct.totpDigits, ct.totpPeriod, ct.totpAlgo, ct.qrLevel, ct.qrSize]) c.addEventListener('change', runCrypto);

const ctThumb = $('#ctFileThumb');
function clearCryptoFile() {
  ct.file = null;
  $('#ctFileBar').hidden = true;
  if (ctThumb.src) URL.revokeObjectURL(ctThumb.src);
  ctThumb.removeAttribute('src');
  ctThumb.hidden = true;
  ct.input.disabled = false;
}
async function loadCryptoFile(f, { run = true } = {}) {
  if (!f) return;
  if (f.size > 50 * 1024 * 1024) return toast('File lớn hơn 50 MB.', true);
  clearCryptoFile();
  ct.file = { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) };
  // Ảnh: hiện ảnh thu nhỏ để biết đang đọc ảnh nào (hữu ích khi dán ảnh chụp màn hình)
  if (/^image\//.test(f.type)) {
    ctThumb.src = URL.createObjectURL(f);
    ctThumb.hidden = false;
  }
  $('#ctFileName').textContent = `${f.name} (${fmtBytes(f.size)})`;
  $('#ctFileBar').hidden = false;
  ct.input.disabled = true;
  if (run) runCrypto();
}
$('#ctFile').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  loadCryptoFile(f);
});
$('#ctFileClear').addEventListener('click', () => { clearCryptoFile(); runCrypto(); ct.input.focus(); });
$('#ctClear').addEventListener('click', () => { clearCryptoFile(); ct.input.value = ''; runCrypto(); ct.input.focus(); });
// Dán ảnh (Ctrl+V) khi ở chế độ Đọc mã QR: ảnh chụp màn hình trong clipboard thành file đầu vào
document.addEventListener('paste', (e) => {
  if (document.documentElement.dataset.app !== 'crypto' || ct.mode !== 'qrdec') return;
  const f = Array.from(e.clipboardData?.files || []).find((x) => x.type.startsWith('image/'));
  if (!f) return;
  e.preventDefault();
  const ext = f.type.split('/')[1].replace('jpeg', 'jpg').replace(/\+.*/, '');
  loadCryptoFile(new File([f], f.name && f.name !== 'image.png' ? f.name : `ảnh dán.${ext}`, { type: f.type }));
});
async function pasteClipboardImage() {
  if (!navigator.clipboard?.read) return false;
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) {
      const blob = await item.getType(type);
      await loadCryptoFile(new File([blob], 'ảnh dán.' + type.split('/')[1].replace('jpeg', 'jpg').replace(/\+.*/, ''), { type }));
      return true;
    }
  }
  return false;
}
$('#ctPaste').addEventListener('click', async () => {
  try {
    if (ct.mode === 'qrdec' && await pasteClipboardImage().catch(() => false)) return;
    clearCryptoFile();
    ct.input.value = await navigator.clipboard.readText();
    runCrypto();
  } catch {
    toast('Trình duyệt chặn đọc clipboard — hãy dán (Ctrl+V) vào ô bên trái.', true);
    ct.input.focus();
  }
});
ct.copy.addEventListener('click', async () => {
  if (ct.mode === 'qrenc' && ct.qrBlob) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': ct.qrBlob })]);
      toast('Đã sao chép ảnh mã QR.');
    } catch {
      toast('Trình duyệt không cho sao chép ảnh — hãy bấm "Tải file".', true);
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(ct.out);
    toast('Đã sao chép kết quả.');
  } catch {
    toast('Trình duyệt không cho phép sao chép.', true);
  }
});
ct.use.addEventListener('click', async () => {
  // Tạo QR -> Đọc QR với chính ảnh vừa tạo, để kiểm tra quét được
  if (ct.mode === 'qrenc' && ct.qrBlob) {
    await loadCryptoFile(new File([ct.qrBlob], 'ma-qr.png', { type: 'image/png' }), { run: false });
    return setCryptoMode('qrdec');
  }
  clearCryptoFile();
  ct.input.value = ct.out;
  // Vừa mã hoá Base64 thì chuyển sang giải mã (và ngược lại) cho tiện kiểm tra
  if (ct.mode === 'b64enc') setCryptoMode('b64dec');
  else if (ct.mode === 'b64dec') setCryptoMode('b64enc');
  else if (ct.mode === 'qrdec') setCryptoMode('qrenc');
  else runCrypto();
});
ct.save.addEventListener('click', () => {
  if (ct.mode === 'qrenc' && ct.qrBlob) return downloadBlob(ct.qrBlob, 'ma-qr.png');
  if (!ct.outBytes) return;
  const ext = sniffType(ct.outBytes) || (utf8Text(ct.outBytes) != null ? 'txt' : 'bin');
  downloadBlob(new Blob([ct.outBytes]), `giai-ma-base64.${ext}`);
});

// ---------- Sinh password ----------
const pw = {
  len: $('#pwLength'), upper: $('#pwUpper'), lower: $('#pwLower'), digits: $('#pwDigits'), symbols: $('#pwSymbols'),
  symbolSet: $('#pwSymbolSet'), noAmbiguous: $('#pwNoAmbiguous'),
  out: $('#pwOut'), copy: $('#pwCopy'), meter: $('#pwMeter'), info: $('#pwInfo'), value: '',
};
pw.symbolSet.value = PASSWORD_SETS.symbols;
function makePassword() {
  const length = Math.min(128, Math.max(4, Math.round(Number(pw.len.value)) || 16));
  pw.symbolSet.disabled = !pw.symbols.checked;
  try {
    const r = generatePassword({
      length, upper: pw.upper.checked, lower: pw.lower.checked, digits: pw.digits.checked, symbols: pw.symbols.checked,
      symbolSet: pw.symbolSet.value.replace(/[\sA-Za-z0-9]/g, '') || PASSWORD_SETS.symbols, noAmbiguous: pw.noAmbiguous.checked,
    });
    pw.value = r.password;
    // Tô màu số / ký tự đặc biệt cho dễ đọc khi gõ tay
    pw.out.replaceChildren(...Array.from(r.password, (ch) => {
      const sp = document.createElement('span');
      sp.textContent = ch;
      if (/\d/.test(ch)) sp.className = 'pw-d';
      else if (!/[A-Za-z]/.test(ch)) sp.className = 'pw-s';
      return sp;
    }));
    const st = passwordStrength(r.entropy);
    pw.meter.dataset.level = st.level;
    pw.info.textContent = `${st.label} · ${length} ký tự · ${r.poolSize} ký tự có thể dùng · ~${Math.round(r.entropy)} bit entropy`;
    pw.out.classList.remove('is-error');
  } catch (err) {
    pw.value = '';
    pw.out.textContent = err.message;
    pw.out.classList.add('is-error');
    pw.meter.dataset.level = 0;
    pw.info.textContent = '';
  }
  pw.copy.disabled = !pw.value;
}
for (const c of [pw.upper, pw.lower, pw.digits, pw.symbols, pw.noAmbiguous]) c.addEventListener('change', makePassword);
pw.len.addEventListener('input', () => { if (Number(pw.len.value) >= 4 && Number(pw.len.value) <= 128) makePassword(); });
pw.len.addEventListener('change', () => { pw.len.value = Math.min(128, Math.max(4, Math.round(Number(pw.len.value)) || 16)); makePassword(); });
pw.symbolSet.addEventListener('input', makePassword);
$('#pwRegen').addEventListener('click', makePassword);
pw.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(pw.value);
    toast('Đã sao chép password.');
  } catch {
    toast('Trình duyệt không cho phép sao chép.', true);
  }
});

// ---------- Sinh cặp khoá ----------
const kg = {
  algo: $('#kgAlgo'), size: $('#kgSize'), purpose: $('#kgPurpose'), format: $('#kgFormat'),
  btn: $('#kgGenerate'), info: $('#kgInfo'), pub: $('#kgPublic'), priv: $('#kgPrivate'),
  keys: null, exported: null,
};
const fillSelect = (sel, items, value) => {
  sel.replaceChildren(...items.map(([v, label]) => new Option(label, v)));
  if (value && items.some(([v]) => v === value)) sel.value = value;
};
(async () => {
  for (const [id, def] of Object.entries(KEY_ALGOS)) {
    if (await keyAlgoSupported(id)) kg.algo.add(new Option(def.label, id));
  }
  updateKgOptions();
})();
function updateKgOptions() {
  const def = KEY_ALGOS[kg.algo.value];
  if (!def) return;
  fillSelect(kg.size, def.sizes, def.defaultSize);
  kg.size.disabled = def.sizes.length === 1;
  $('#kgPurposeField').hidden = !def.purposes;
  if (def.purposes) fillSelect(kg.purpose, def.purposes, kg.purpose.value);
  fillSelect(kg.format, keyFormats(kg.algo.value), kg.format.value);
  // Khoá đối xứng chỉ có một khoá
  $('#kgPublicCol').hidden = def.kind === 'secret';
  $('#kgSaveBoth').hidden = def.kind === 'secret';
  $('#kgPrivateTitle').textContent = def.kind === 'secret' ? 'Khoá bí mật (đối xứng)' : 'Khoá bí mật';
}
kg.algo.addEventListener('change', () => { updateKgOptions(); resetKgOutput(); });
kg.size.addEventListener('change', resetKgOutput);
kg.purpose.addEventListener('change', resetKgOutput);
kg.format.addEventListener('change', () => { if (kg.keys) showKeys(); });
function resetKgOutput() {
  kg.keys = null;
  kg.exported = null;
  kg.info.hidden = true;
  kg.pub.innerHTML = '<span class="muted">Chọn phương thức, độ dài rồi bấm "Sinh khoá".</span>';
  kg.priv.textContent = '';
  $$('[data-kg-copy], [data-kg-save]').forEach((b) => { b.disabled = true; });
  $('#kgSaveBoth').disabled = true;
}
async function showKeys() {
  kg.exported = await exportKeys(kg.keys, kg.format.value);
  kg.pub.textContent = kg.exported.publicText || '';
  kg.priv.textContent = kg.exported.privateText;
  const pem = /^(pem|pkcs1)$/.test(kg.format.value);
  kg.pub.classList.toggle('is-pem', pem);
  kg.priv.classList.toggle('is-pem', pem);
  $$('[data-kg-copy], [data-kg-save]').forEach((b) => { b.disabled = !kg.exported[`${b.dataset.kgCopy || b.dataset.kgSave}Text`]; });
  $('#kgSaveBoth').disabled = !(kg.exported.publicText && kg.exported.privateText);
}
kg.btn.addEventListener('click', async () => {
  const def = KEY_ALGOS[kg.algo.value];
  kg.btn.disabled = true;
  kg.btn.textContent = 'Đang sinh…';
  kg.pub.classList.add('is-busy');
  kg.priv.classList.add('is-busy');
  const t0 = performance.now();
  try {
    kg.keys = await generateKeys(kg.algo.value, kg.size.value, def.purposes ? kg.purpose.value : undefined);
    const ms = Math.round(performance.now() - t0);
    await showKeys();
    const fp = await keyFingerprint(kg.keys);
    const purpose = def.purposes ? def.purposes.find(([v]) => v === kg.purpose.value)[1] : '';
    const item = (label, value) => { const sp = document.createElement('span'); sp.append(Object.assign(document.createElement('b'), { textContent: label + ': ' }), value); return sp; };
    const code = Object.assign(document.createElement('code'), { textContent: fp.base64, title: fp.hex });
    const test = Object.assign(document.createElement('span'), { textContent: 'đang kiểm tra…' });
    kg.info.replaceChildren(
      item('Khoá', `${def.label} · ${kg.size.selectedOptions[0].textContent}${purpose ? ' · ' + purpose : ''}`),
      item('JWK alg', kg.keys.jwkAlg),
      item(def.kind === 'secret' ? 'Vân tay SHA-256' : 'Vân tay khoá công khai', code),
      item('Thời gian sinh', `${ms} ms`),
      item('Tự kiểm tra', test),
    );
    kg.info.hidden = false;
    try {
      test.textContent = `✓ ${await selfTestKeys(kg.keys)}`;
      test.className = 'is-ok';
    } catch (err) {
      test.textContent = `✗ ${err.message}`;
      test.className = 'is-error';
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    kg.btn.disabled = false;
    kg.btn.textContent = 'Sinh khoá';
    kg.pub.classList.remove('is-busy');
    kg.priv.classList.remove('is-busy');
  }
});
$$('[data-kg-copy]').forEach((b) => b.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(kg.exported[`${b.dataset.kgCopy}Text`]);
    toast(b.dataset.kgCopy === 'public' ? 'Đã sao chép khoá công khai.' : 'Đã sao chép khoá bí mật.');
  } catch {
    toast('Trình duyệt không cho phép sao chép.', true);
  }
}));
function saveKey(which) {
  const prefix = `${kg.keys.algo.toLowerCase()}-${kg.keys.size.toLowerCase()}`;
  const name = `${prefix}-${kg.exported[`${which}Name`]}`;
  downloadBlob(new Blob([kg.exported[`${which}Text`]], { type: 'text/plain;charset=utf-8' }), name);
}
$$('[data-kg-save]').forEach((b) => b.addEventListener('click', () => saveKey(b.dataset.kgSave)));
// Tải cả cặp khoá: file thứ hai cách 300 ms — trình duyệt có thể hỏi "cho phép tải nhiều file" ở lần đầu
$('#kgSaveBoth').addEventListener('click', () => {
  if (!kg.exported?.publicText || !kg.exported?.privateText) return;
  saveKey('public');
  setTimeout(() => saveKey('private'), 300);
  toast('Đang tải khoá công khai và khoá bí mật.');
});

// ---------- Bản desktop (Electron) ----------
// Mở file từ hệ điều hành (nhấp đúp .md, "Mở bằng", menu Tệp > Mở) và các lệnh từ menu ứng dụng
if (window.desktop) {
  document.documentElement.classList.add('is-desktop');
  window.desktop.onOpenFile(async ({ name, size, content }) => {
    showSkeleton();
    await loadMarkdown(content, { name, size, source: 'file' });
    activateTab('preview');
  });
  window.desktop.onMenu((action) => {
    if (action.startsWith('tab:')) return activateTab(action.slice(4));
    if (action === 'sample') return $('#btnSample').click();
    if (action === 'print-options') return openPrintMenu();
    if (!state.markdown) return toast('Hãy mở một tài liệu trước.');
    if (action === 'pdf') el.btnPdf.click();
    else if (action === 'txt') el.btnTxt.click();
    else if (action === 'print') printFallback();
  });
  // Nút "Chọn file" dùng hộp thoại của hệ điều hành để nhớ được đường dẫn file
  for (const b of [$('#btnEmptyOpen'), $('#btnQuickOpen')]) {
    b.addEventListener('click', (e) => { e.stopImmediatePropagation(); window.desktop.openDialog(); }, true);
  }
  window.desktop.ready();
}
