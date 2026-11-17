/**
 * ترميز ASN.1 DER مصغّر — يكفي لبناء طلب الشهادة (CSR) واستخراج توقيع الشهادة.
 */

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export const tlv = (tag: number, value: Buffer) => Buffer.concat([Buffer.from([tag]), len(value.length), value]);

export const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
export const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
export const int = (n: number) => tlv(0x02, Buffer.from([n]));
export const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
export const printable = (s: string) => tlv(0x13, Buffer.from(s, 'ascii'));
export const octet = (b: Buffer) => tlv(0x04, b);
export const bitString = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
/** وسم سياقي مُركّب [n] */
export const ctx = (n: number, value: Buffer) => tlv(0xa0 | n, value);

export function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number);
  const out: number[] = [40 * parts[0] + parts[1]];
  for (const p of parts.slice(2)) {
    const stack = [p & 0x7f];
    let v = p >> 7;
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...stack);
  }
  return tlv(0x06, Buffer.from(out));
}

/** اسم مميّز (Name): قائمة [OID, قيمة مرمّزة] بالترتيب */
export const name = (attrs: [string, Buffer][]) => seq(...attrs.map(([o, v]) => set(seq(oid(o), v))));

// ───── قراءة DER (لاستخراج قيمة التوقيع من الشهادة) ─────

interface Node { tag: number; start: number; headerLen: number; length: number }

function read(buf: Buffer, pos: number): Node {
  const tag = buf[pos];
  let l = buf[pos + 1];
  let headerLen = 2;
  if (l & 0x80) {
    const n = l & 0x7f;
    l = 0;
    for (let i = 0; i < n; i++) l = (l << 8) | buf[pos + 2 + i];
    headerLen += n;
  }
  return { tag, start: pos, headerLen, length: l };
}

function children(buf: Buffer, parent: Node): Node[] {
  const out: Node[] = [];
  let p = parent.start + parent.headerLen;
  const end = p + parent.length;
  while (p < end) {
    const n = read(buf, p);
    out.push(n);
    p = n.start + n.headerLen + n.length;
  }
  return out;
}

/** عناصر SEQUENCE الأعلى كاملة (وسم + طول + قيمة) — يرمي خطأ إن كان الترميز تالفًا */
export function elements(buf: Buffer): Buffer[] {
  if (buf.length < 2) throw new Error('DER قصير');
  const root = read(buf, 0);
  if (root.start + root.headerLen + root.length > buf.length) throw new Error('DER مقطوع');
  return children(buf, root).map((n) => {
    const end = n.start + n.headerLen + n.length;
    if (end > buf.length || n.length < 0) throw new Error('DER مقطوع');
    return buf.subarray(n.start, end);
  });
}

/** قيمة العنصر بدون الوسم والطول */
export function valueOf(el: Buffer): Buffer {
  const n = read(el, 0);
  return el.subarray(n.headerLen, n.headerLen + n.length);
}

/** Certificate ::= SEQUENCE { tbs, signatureAlgorithm, signatureValue BIT STRING } */
export function certificateSignature(certDer: Buffer): Buffer {
  const root = read(certDer, 0);
  const [, , sig] = children(certDer, root);
  if (!sig || sig.tag !== 0x03) throw new Error('شهادة غير صالحة');
  // نتجاوز بايت "unused bits"
  return certDer.subarray(sig.start + sig.headerLen + 1, sig.start + sig.headerLen + sig.length);
}
