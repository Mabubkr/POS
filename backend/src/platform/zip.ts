import { Writable } from 'stream';
import { createDeflateRaw } from 'zlib';

/**
 * كاتب ZIP متدفّق بسيط (دون مكتبات): كل ملف يُضغط ويُكتب مباشرة إلى الاستجابة،
 * فلا يُحمَّل التصدير كاملًا في الذاكرة. يدعم أسماء الملفات العربية (UTF-8).
 * الحد: 4 جيجابايت للملف الواحد وللأرشيف (دون ZIP64) — كافٍ لتصدير منشأة.
 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function dosTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

interface Entry { name: Buffer; crc: number; csize: number; usize: number; offset: number; time: number; date: number }

export class ZipWriter {
  private offset = 0;
  private entries: Entry[] = [];
  constructor(private readonly out: Writable) {}

  private write(buf: Buffer): Promise<void> {
    this.offset += buf.length;
    return new Promise((ok, fail) => {
      if (this.out.destroyed) fail(new Error('انقطع الاتصال أثناء التصدير'));
      else if (this.out.write(buf)) ok();
      else this.out.once('drain', ok);
    });
  }

  /** ملف جديد: [produce] تكتب محتواه على دفعات عبر الدالة المعطاة */
  async file(name: string, produce: (write: (chunk: string | Buffer) => Promise<void>) => Promise<void>) {
    const nameBuf = Buffer.from(name, 'utf8');
    const { time, date } = dosTime(new Date());
    const offset = this.offset;
    // ترويسة محلية: الحجم والـ CRC يأتيان بعد البيانات (العلم 0x08) + أسماء UTF-8 (0x0800)
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0808, 6);
    h.writeUInt16LE(8, 8);
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt16LE(nameBuf.length, 26);
    await this.write(Buffer.concat([h, nameBuf]));

    let crc = 0;
    let usize = 0;
    let csize = 0;
    const deflate = createDeflateRaw({ level: 6 });
    const pending: Promise<void>[] = [];
    deflate.on('data', (c: Buffer) => { csize += c.length; pending.push(this.write(c)); });
    const done = new Promise<void>((ok, fail) => { deflate.on('end', ok); deflate.on('error', fail); });
    const push = async (chunk: string | Buffer) => {
      const b = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      if (!b.length) return;
      crc = crc32(b, crc);
      usize += b.length;
      if (!deflate.write(b)) await new Promise<void>((ok) => deflate.once('drain', ok));
    };
    await produce(push);
    deflate.end();
    await done;
    await Promise.all(pending);

    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    dd.writeUInt32LE(csize, 8);
    dd.writeUInt32LE(usize, 12);
    await this.write(dd);
    this.entries.push({ name: nameBuf, crc, csize, usize, offset, time, date });
  }

  /** الفهرس المركزي ونهاية الأرشيف */
  async finish() {
    const start = this.offset;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0808, 8);
      c.writeUInt16LE(8, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.csize, 20);
      c.writeUInt32LE(e.usize, 24);
      c.writeUInt16LE(e.name.length, 28);
      c.writeUInt32LE(e.offset, 42);
      await this.write(Buffer.concat([c, e.name]));
    }
    const size = this.offset - start;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(start, 16);
    await this.write(end);
  }
}
