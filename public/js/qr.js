// Tạo / đọc mã QR. Bundle riêng thành public/vendor/qr.js (scripts/build.js) và chỉ tải
// khi mở chế độ QR của tab Mã hoá (xem loadQr trong app.js) — không nằm trong lần tải trang đầu.
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';

// Mặc định thư viện chỉ lấy byte thấp của mỗi ký tự → mã hoá UTF-8 để giữ tiếng Việt, emoji…
qrcode.stringToBytes = (s) => Array.from(new TextEncoder().encode(s));

export const QR_LEVELS = { L: 'L — 7%', M: 'M — 15%', Q: 'Q — 25%', H: 'H — 30%' };

// Trả về ma trận ô của mã QR (phiên bản nhỏ nhất đủ chứa văn bản).
export function makeQr(text, level = 'M') {
  const qr = qrcode(0, level);
  qr.addData(text, 'Byte');
  try {
    qr.make();
  } catch (err) {
    if (/overflow/i.test(String(err))) {
      throw new Error(`Văn bản quá dài cho một mã QR (${new TextEncoder().encode(text).length} byte). Mức sửa lỗi ${level} chứa tối đa ~${{ L: 2953, M: 2331, Q: 1663, H: 1273 }[level]} byte — thử mức thấp hơn hoặc rút gọn.`);
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
  const size = qr.getModuleCount();
  return { size, version: (size - 17) / 4, level, isDark: (r, c) => qr.isDark(r, c) };
}

// Vẽ mã QR lên canvas: đen trên nền trắng, chừa lề 4 ô theo chuẩn để máy quét dễ nhận.
export function drawQr(qr, targetPx = 512, margin = 4) {
  const cells = qr.size + margin * 2;
  const cell = Math.max(1, Math.floor(targetPx / cells));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = cell * cells;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
  }
  return canvas;
}

// Đọc mã QR từ ảnh (bytes của file png/jpg/webp/gif/svg/bmp). Trả về null nếu không thấy mã.
export async function readQr(bytes, type = '') {
  if (!type && /^\s*(<\?xml|<svg)/i.test(new TextDecoder().decode(bytes.subarray(0, 100)))) type = 'image/svg+xml';
  const img = await loadImage(new Blob([bytes], type ? { type } : undefined));
  // SVG không ghi width/height thì trình duyệt báo cỡ 0 -> vẽ ở 800px
  const iw = img.naturalWidth || 800;
  const ih = img.naturalHeight || 800;
  // Ảnh quá lớn làm jsQR chậm và đôi khi trượt; thử vài cỡ từ lớn tới nhỏ
  const longest = Math.max(iw, ih);
  const sizes = [...new Set([Math.min(longest, 1600), Math.min(longest, 800), Math.min(longest, 400)])];
  for (const s of sizes) {
    const scale = s / longest;
    const w = Math.max(1, Math.round(iw * scale));
    const h = Math.max(1, Math.round(ih * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // ảnh PNG nền trong suốt -> nền trắng
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const hit = jsQR(data, w, h, { inversionAttempts: 'attemptBoth' });
    if (hit) {
      const raw = Uint8Array.from(hit.binaryData);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = hit.data; }
      return { text, bytes: raw, version: hit.version, width: iw, height: ih };
    }
  }
  return null;
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không mở được ảnh — hãy dùng file PNG, JPG, WebP, GIF hoặc SVG.')); };
    img.src = url;
  });
}
