// Chuẩn bị tài nguyên tĩnh trước khi chạy/deploy (Vercel phục vụ public/ như site tĩnh).
// Gộp tài nguyên để trang mở với ít request nhất:
//  - public/vendor/app.css   : font-face + highlight.js theme + document.css + app.css (1 file CSS)
//  - public/vendor/libs.js   : marked + DOMPurify + highlight.js (1 file thư viện)
//  - public/vendor/app.js    : public/js/app.js và các module nó import, bundle bằng esbuild
//  - public/vendor/mermaid.js: chỉ tải khi tài liệu có sơ đồ (xem loadMermaid trong app.js)
//  - public/vendor/qr.js     : tạo / đọc mã QR, chỉ tải khi mở chế độ QR (xem loadQr trong app.js)
//  - public/vendor/fonts/    : mỗi độ đậm 1 file woff2 (đã gộp subset, sinh bởi scripts/make-fonts.py)
// Đồng thời sinh lib/pdf-assets.generated.js (font base64 + CSS) để serverless function nhúng vào HTML in PDF.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NM = path.join(ROOT, 'node_modules');
const PUBLIC = path.join(ROOT, 'public');
const VENDOR = path.join(PUBLIC, 'vendor');
const FONT_SRC = path.join(ROOT, 'assets/fonts');

fs.rmSync(VENDOR, { recursive: true, force: true });
fs.mkdirSync(path.join(VENDOR, 'fonts'), { recursive: true });

const read = (p) => fs.readFileSync(p, 'utf8');

// ---------- Thư viện ----------
// marked, DOMPurify, highlight.js là UMD gán biến global → nối lại thành 1 file, giữ đúng thứ tự cũ.
const LIBS = ['marked/lib/marked.umd.js', 'dompurify/dist/purify.min.js', '@highlightjs/cdn-assets/highlight.min.js'];
fs.writeFileSync(path.join(VENDOR, 'libs.js'), LIBS.map((src) => `/* ${src} */\n${read(path.join(NM, src))}\n;`).join('\n'));
fs.copyFileSync(path.join(NM, 'mermaid/dist/mermaid.min.js'), path.join(VENDOR, 'mermaid.js'));

// ---------- Font ----------
const FONTS = [
  { file: 'be-vietnam-pro', family: 'Be Vietnam Pro', faces: [[400, 'normal'], [400, 'italic'], [500, 'normal'], [600, 'normal'], [700, 'normal']] },
  { file: 'jetbrains-mono', family: 'JetBrains Mono', faces: [[400, 'normal'], [600, 'normal']] },
];
let webFontCss = '';
let pdfFontCss = '';
for (const { file, family, faces } of FONTS) {
  for (const [weight, style] of faces) {
    const name = `${file}-${weight}-${style}.woff2`;
    const src = path.join(FONT_SRC, name);
    fs.copyFileSync(src, path.join(VENDOR, 'fonts', name));
    const face = (url) => `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url(${url}) format('woff2');}\n`;
    webFontCss += face(`./fonts/${name}`);
    pdfFontCss += face(`data:font/woff2;base64,${fs.readFileSync(src).toString('base64')}`);
  }
}

// ---------- CSS ----------
const docCss = read(path.join(PUBLIC, 'css/document.css'));
const hljsCss = read(path.join(NM, '@highlightjs/cdn-assets/styles/github.min.css'));
const appCss = read(path.join(PUBLIC, 'css/app.css'));
fs.writeFileSync(path.join(VENDOR, 'app.css'), [webFontCss, hljsCss, docCss, appCss].join('\n'));

// ---------- JS ứng dụng ----------
await build({
  entryPoints: [path.join(PUBLIC, 'js/app.js')],
  outfile: path.join(VENDOR, 'app.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  sourcemap: 'linked',
  logLevel: 'warning',
});
// Thư viện QR: bundle riêng, app.js nạp bằng import() động khi cần
await build({
  entryPoints: [path.join(PUBLIC, 'js/qr.js')],
  outfile: path.join(VENDOR, 'qr.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  logLevel: 'warning',
});

// ---------- Tài nguyên cho PDF phía server ----------
fs.writeFileSync(
  path.join(ROOT, 'lib/pdf-assets.generated.js'),
  '// File sinh tự động bởi scripts/build.js — không sửa tay\n' +
    `export const FONT_CSS = ${JSON.stringify(pdfFontCss)};\n` +
    `export const DOC_CSS = ${JSON.stringify(docCss)};\n` +
    `export const HLJS_CSS = ${JSON.stringify(hljsCss)};\n`
);

console.log('build: đã chuẩn bị public/vendor và lib/pdf-assets.generated.js');
