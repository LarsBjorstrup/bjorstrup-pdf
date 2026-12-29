// Tæller digitale signaturer i en ukrypteret PDF. Kører synkront i en module worker.

type Value = null | boolean | number | string | Uint8Array | Ref | Stream | Value[] | Map<string, Value>;
type Dict = Map<string, Value>;

class Ref {
  constructor(readonly num: number, readonly gen: number) {}
}
class Stream {
  constructor(readonly dict: Dict, readonly start: number) {}
}
// Fejl i selve objektets krop (header var i orden)
class BodyError extends Error {
  constructor(readonly src: Uint8Array, readonly s: number, readonly e: number) {
    super('body');
  }
  // Kan objektet være en widget/signatur? Billigt råtjek
  suspicious(): boolean {
    const r = this.src.subarray(this.s, this.e);
    return r.includes(0x23) || SUSP.some((p) => find(r, p, 0) >= 0);
  }
}

const MAX_STREAM = 64 << 20; // maks. dekodet størrelse pr. stream
const STM_CACHE = 256 << 20; // maks. samlet cache for objektstrømme
const MAX_OBJ = 0x7fffff; // højeste objektnummer
const MAX_DEPTH = 64; // maks. indlejring
const MAX_FIELDS = 500_000; // sikkerhedsgrænse for feltknuder
const MAX_PAGE_NODES = 4_000_000;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const PDFH = enc('%PDF-');
const STARTXREF = enc('startxref');
const ENDSTREAM = enc('endstream');
const ENDOBJ = enc('endobj');
const BR = enc('ByteRange');
const SUSP = ['/Widget', '/FT', '/Sig', '/ByteRange'].map(enc);

// Tegnklasser: 0 = almindelig, WS = blanktegn, DL = skilletegn
const WS = 1;
const DL = 2;
const CT = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) CT[c] = WS;
for (const c of '()<>[]{}/%') CT[c.charCodeAt(0)] = DL;
const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) HEX['0123456789abcdef'.charCodeAt(i)] = HEX['0123456789ABCDEF'.charCodeAt(i)] = i;

function find(b: Uint8Array, pat: Uint8Array, from: number, to = b.length): number {
  const s = to < b.length ? b.subarray(0, to) : b;
  const m = pat.length;
  const last = s.length - m;
  for (let i = s.indexOf(pat[0], from); i >= 0 && i <= last; i = s.indexOf(pat[0], i + 1)) {
    let k = 1;
    while (k < m && s[i + k] === pat[k]) k++;
    if (k === m) return i;
  }
  return -1;
}

function rfind(b: Uint8Array, pat: Uint8Array, min: number): number {
  const m = pat.length;
  if (b.length < m) return -1;
  for (let i = b.lastIndexOf(pat[0], b.length - m); i >= min; i = i > 0 ? b.lastIndexOf(pat[0], i - 1) : -1) {
    let k = 1;
    while (k < m && b[i + k] === pat[k]) k++;
    if (k === m) return i;
  }
  return -1;
}

function skipWs(b: Uint8Array, i: number, n: number): number {
  while (i < n) {
    const c = b[i];
    if (CT[c] === WS) i++;
    else if (c === 0x25) {
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
    } else break;
  }
  return i;
}

function digits(b: Uint8Array, i: number, n: number): number {
  while (i < n && b[i] >= 0x30 && b[i] <= 0x39) i++;
  return i;
}

const isUint = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const nm = (v: Value | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
const has = (d: Dict, k: string): boolean => {
  const x = d.get(k);
  return x !== undefined && x !== null;
};
const sigType = (t: Value | undefined): boolean => t === 'Sig' || t === 'DocTimeStamp';

// Er /V en egentlig signaturværdi?
function signed(v: Value | undefined): boolean {
  if (v === undefined || v === null) return false;
  if (v instanceof Map) {
    for (const x of v.values()) if (x !== null) return true;
    return false;
  }
  if (v instanceof Uint8Array) return v.length > 0;
  return true;
}

// Indeholder værdien en dict der ligner en signatur?
function deepSig(v0: Value | undefined): boolean {
  const st: Value[] = [v0 ?? null];
  for (let v = st.pop(), n = 0; v !== undefined; v = st.pop()) {
    if (++n > 100_000) throw new Error('deep');
    const d = v instanceof Stream ? v.dict : v;
    if (d instanceof Map) {
      if (has(d, 'ByteRange') && (has(d, 'Contents') || has(d, 'SubFilter') || has(d, 'Filter') || sigType(d.get('Type')))) return true;
      for (const x of d.values()) st.push(x);
    } else if (Array.isArray(d)) for (const x of d) st.push(x);
  }
  return false;
}

// ---- Inflate (RFC 1950/1951) ----

const LBASE = new Uint16Array([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]);
const LEXT = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]);
const DBASE = new Uint16Array([1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]);
const DEXT = new Uint8Array([0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]);
const CLORD = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// Opslagstabel indekseret med bitvendt kode: (symbol << 4) | længde
interface Huff { t: Int32Array; n: number }

function huff(lens: Uint8Array): Huff {
  const cnt = new Int32Array(16);
  const next = new Int32Array(16);
  let max = 0;
  for (let s = 0; s < lens.length; s++) {
    cnt[lens[s]]++;
    if (lens[s] > max) max = lens[s];
  }
  cnt[0] = 0;
  let code = 0;
  let left = 1;
  for (let l = 1; l < 16; l++) {
    code = (code + cnt[l - 1]) << 1;
    next[l] = code;
    left = (left << 1) - cnt[l];
    if (left < 0) throw new Error('inflate: huff');
  }
  const n = max || 1;
  const t = new Int32Array(1 << n);
  for (let s = 0; s < lens.length; s++) {
    const l = lens[s];
    if (!l) continue;
    let c = next[l]++;
    let r = 0;
    for (let k = 0; k < l; k++) {
      r = (r << 1) | (c & 1);
      c >>= 1;
    }
    for (let i = r; i < t.length; i += 1 << l) t[i] = (s << 4) | l;
  }
  return { t, n };
}

let FIX: [Huff, Huff] | null = null;
function fixed(): [Huff, Huff] {
  if (!FIX) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288);
    FIX = [huff(l), huff(new Uint8Array(32).fill(5))];
  }
  return FIX;
}

class Inflate {
  private p = 0;
  private bb = 0;
  private bc = 0;
  private o = 0;
  private out: Uint8Array;

  constructor(private readonly s: Uint8Array, private readonly cap: number) {
    this.out = new Uint8Array(Math.min(cap, Math.max(1024, s.length * 4)));
  }

  run(): Uint8Array {
    const s = this.s;
    // zlib-header er valgfri; adler32 og efterfølgende affald ignoreres
    if (s.length >= 2 && (s[0] & 15) === 8 && s[0] >> 4 < 8 && ((s[0] << 8) | s[1]) % 31 === 0) {
      if (s[1] & 32) throw new Error('inflate: dict');
      this.p = 2;
    }
    for (let last = 0; !last; ) {
      last = this.bits(1);
      const t = this.bits(2);
      if (t === 0) this.stored();
      else if (t === 1) {
        const [l, d] = fixed();
        this.codes(l, d);
      } else if (t === 2) this.dynamic();
      else throw new Error('inflate: block');
    }
    const o = this.o;
    return o < this.out.length >> 1 ? this.out.slice(0, o) : this.out.subarray(0, o);
  }

  private bits(n: number): number {
    while (this.bc < n) {
      if (this.p >= this.s.length) throw new Error('inflate: eof');
      this.bb |= this.s[this.p++] << this.bc;
      this.bc += 8;
    }
    const v = this.bb & ((1 << n) - 1);
    this.bb >>>= n;
    this.bc -= n;
    return v;
  }

  private sym(h: Huff): number {
    const s = this.s;
    while (this.bc < h.n && this.p < s.length) {
      this.bb |= s[this.p++] << this.bc;
      this.bc += 8;
    }
    const e = h.t[this.bb & ((1 << h.n) - 1)];
    const l = e & 15;
    if (l === 0 || l > this.bc) throw new Error('inflate: code');
    this.bb >>>= l;
    this.bc -= l;
    return e >>> 4;
  }

  private need(n: number): void {
    const want = this.o + n;
    if (want <= this.out.length) return;
    if (want > this.cap) throw new Error('inflate: size');
    const nb = new Uint8Array(Math.min(this.cap, Math.max(want, this.out.length * 2)));
    nb.set(this.out.subarray(0, this.o));
    this.out = nb;
  }

  private stored(): void {
    // Til bytegrænse: læg hele bytes i bufferen tilbage
    this.p -= this.bc >> 3;
    this.bb = 0;
    this.bc = 0;
    const s = this.s;
    const p = this.p;
    if (p + 4 > s.length) throw new Error('inflate: eof');
    const len = s[p] | (s[p + 1] << 8);
    if ((len ^ 0xffff) !== (s[p + 2] | (s[p + 3] << 8))) throw new Error('inflate: stored');
    if (p + 4 + len > s.length) throw new Error('inflate: eof');
    this.need(len);
    this.out.set(s.subarray(p + 4, p + 4 + len), this.o);
    this.o += len;
    this.p = p + 4 + len;
  }

  private dynamic(): void {
    const nl = this.bits(5) + 257;
    const nd = this.bits(5) + 1;
    const nc = this.bits(4) + 4;
    if (nl > 286 || nd > 30) throw new Error('inflate: counts');
    const cl = new Uint8Array(19);
    for (let i = 0; i < nc; i++) cl[CLORD[i]] = this.bits(3);
    const ch = huff(cl);
    const tot = nl + nd;
    const lens = new Uint8Array(tot);
    for (let i = 0; i < tot; ) {
      const sym = this.sym(ch);
      if (sym < 16) {
        lens[i++] = sym;
        continue;
      }
      let rep: number;
      let val = 0;
      if (sym === 16) {
        if (i === 0) throw new Error('inflate: repeat');
        val = lens[i - 1];
        rep = 3 + this.bits(2);
      } else if (sym === 17) rep = 3 + this.bits(3);
      else rep = 11 + this.bits(7);
      if (i + rep > tot) throw new Error('inflate: repeat');
      lens.fill(val, i, i + rep);
      i += rep;
    }
    if (!lens[256]) throw new Error('inflate: eob');
    this.codes(huff(lens.subarray(0, nl)), huff(lens.subarray(nl)));
  }

  private codes(L: Huff, D: Huff): void {
    for (;;) {
      const sym = this.sym(L);
      if (sym < 256) {
        if (this.o >= this.out.length) this.need(1);
        this.out[this.o++] = sym;
      } else if (sym === 256) return;
      else {
        const li = sym - 257;
        if (li >= 29) throw new Error('inflate: length');
        const len = LBASE[li] + this.bits(LEXT[li]);
        const di = this.sym(D);
        if (di >= 30) throw new Error('inflate: dist');
        const dist = DBASE[di] + this.bits(DEXT[di]);
        if (dist > this.o) throw new Error('inflate: dist');
        this.need(len);
        const out = this.out;
        let o = this.o;
        for (const e = o + len; o < e; o++) out[o] = out[o - dist];
        this.o = o;
      }
    }
  }
}

// PNG- (10-15) og TIFF-prædiktor (2, 8 bit)
function unpredict(d: Uint8Array, pr: Dict | null): Uint8Array {
  const g = (k: string, def: number): number => {
    const v = pr?.get(k);
    return typeof v === 'number' ? v : def;
  };
  const pred = g('Predictor', 1);
  if (pred <= 1) return d;
  const colors = g('Colors', 1);
  const bpc = g('BitsPerComponent', 8);
  const cols = g('Columns', 1);
  if (!Number.isInteger(colors) || colors < 1 || colors > 64 || ![1, 2, 4, 8, 16].includes(bpc) || !Number.isInteger(cols) || cols < 1) {
    throw new Error('predictor params');
  }
  if (pred === 2) {
    if (bpc !== 8) throw new Error('tiff bpc');
    const out = d.slice();
    const row = colors * cols;
    for (let r = 0; r < out.length; r += row) {
      const e = Math.min(r + row, out.length);
      for (let i = r + colors; i < e; i++) out[i] += out[i - colors];
    }
    return out;
  }
  if (pred < 10 || pred > 15) throw new Error('predictor');
  const bpp = Math.max(1, (colors * bpc + 7) >> 3);
  const row = (colors * bpc * cols + 7) >> 3;
  const rows = Math.ceil(d.length / (row + 1));
  if (rows * row > MAX_STREAM) throw new Error('predictor size');
  const out = new Uint8Array(rows * row);
  for (let r = 0, s = 0; r < rows; r++) {
    const ft = d[s++];
    const o = r * row;
    for (let i = 0; i < row; i++, s++) {
      const x = s < d.length ? d[s] : 0;
      const a = i >= bpp ? out[o + i - bpp] : 0;
      const up = r > 0 ? out[o + i - row] : 0;
      let v: number;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + up; break;
        case 3: v = x + ((a + up) >> 1); break;
        case 4: {
          const c = r > 0 && i >= bpp ? out[o + i - row - bpp] : 0;
          const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c);
          break;
        }
        default: throw new Error('png filter');
      }
      out[o + i] = v;
    }
  }
  return out;
}

// ---- Objektparser ----

let scratch = new Uint8Array(1024);

class Parser {
  private int = false;

  constructor(readonly b: Uint8Array, public i: number, readonly end: number = b.length) {}

  ws(): void {
    this.i = skipWs(this.b, this.i, this.end);
  }

  // Nøgleord efterfulgt af ikke-almindeligt tegn
  kw(s: string): boolean {
    const n = s.length;
    const b = this.b;
    if (this.i + n > this.end) return false;
    for (let k = 0; k < n; k++) if (b[this.i + k] !== s.charCodeAt(k)) return false;
    const j = this.i + n;
    if (j < this.end && CT[b[j]] === 0) return false;
    this.i = j;
    return true;
  }

  tryUint(): number {
    this.ws();
    const s = this.i;
    const e = digits(this.b, s, this.end);
    if (e === s) return -1;
    let v = 0;
    for (let i = s; i < e; i++) v = v * 10 + this.b[i] - 0x30;
    this.i = e;
    return v;
  }

  uint(): number {
    const v = this.tryUint();
    if (v < 0) throw new Error('int');
    return v;
  }

  value(d: number): Value {
    if (d > MAX_DEPTH) throw new Error('depth');
    this.ws();
    const b = this.b;
    const i = this.i;
    if (i >= this.end) throw new Error('eof');
    const c = b[i];
    if (c === 0x2f) return this.name();
    if (c === 0x5b) {
      this.i++;
      const a: Value[] = [];
      for (;;) {
        this.ws();
        if (this.i < this.end && b[this.i] === 0x5d) {
          this.i++;
          return a;
        }
        a.push(this.value(d + 1));
      }
    }
    if (c === 0x3c) {
      if (i + 1 < this.end && b[i + 1] === 0x3c) {
        this.i += 2;
        const m: Dict = new Map();
        for (;;) {
          this.ws();
          const j = this.i;
          if (j + 1 < this.end && b[j] === 0x3e && b[j + 1] === 0x3e) {
            this.i += 2;
            return m;
          }
          if (j >= this.end || b[j] !== 0x2f) throw new Error('dict');
          const k = this.name();
          m.set(k, this.value(d + 1));
        }
      }
      return this.hex();
    }
    if (c === 0x28) return this.lit();
    if ((c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) return this.numRef();
    if (this.kw('true')) return true;
    if (this.kw('false')) return false;
    if (this.kw('null')) return null;
    throw new Error('token');
  }

  private number(): number {
    const b = this.b;
    const end = this.end;
    let i = this.i, v = 0, sc = 0, dig = false, neg = false, sign = false;
    if (b[i] === 0x2d || b[i] === 0x2b) {
      neg = b[i] === 0x2d;
      sign = true;
      i++;
    }
    for (; i < end; i++) {
      const c = b[i];
      if (c >= 0x30 && c <= 0x39) {
        dig = true;
        if (sc) {
          sc *= 10;
          v += (c - 0x30) / sc;
        } else v = v * 10 + c - 0x30;
      } else if (c === 0x2e && !sc) sc = 1;
      else break;
    }
    if (!dig) throw new Error('num');
    this.i = i;
    this.int = !sign && !sc;
    return neg ? -v : v;
  }

  // Tal eller "n g R"
  private numRef(): Value {
    const n = this.number();
    if (!this.int) return n;
    const save = this.i;
    const g = this.tryUint();
    if (g >= 0) {
      this.ws();
      if (this.kw('R')) return new Ref(n, g);
    }
    this.i = save;
    return n;
  }

  private name(): string {
    const b = this.b;
    const end = this.end;
    let i = this.i + 1;
    let s = '';
    while (i < end) {
      let c = b[i];
      if (CT[c] !== 0) break;
      if (c === 0x23 && i + 2 < end && HEX[b[i + 1]] >= 0 && HEX[b[i + 2]] >= 0) {
        c = HEX[b[i + 1]] * 16 + HEX[b[i + 2]];
        i += 3;
      } else i++;
      s += String.fromCharCode(c);
    }
    this.i = i;
    return s;
  }

  private hex(): Uint8Array {
    const b = this.b;
    const close = b.indexOf(0x3e, this.i + 1);
    if (close < 0 || close >= this.end) throw new Error('hex');
    const out = new Uint8Array((close - this.i) >> 1);
    let n = 0;
    let hi = -1;
    for (let i = this.i + 1; i < close; i++) {
      const h = HEX[b[i]];
      if (h < 0) {
        if (CT[b[i]] === WS) continue;
        throw new Error('hex');
      }
      if (hi < 0) hi = h;
      else {
        out[n++] = hi * 16 + h;
        hi = -1;
      }
    }
    if (hi >= 0) out[n++] = hi * 16;
    this.i = close + 1;
    return out.subarray(0, n);
  }

  private lit(): Uint8Array {
    const b = this.b;
    const end = this.end;
    let i = this.i + 1, depth = 1, n = 0, out = scratch;
    for (;;) {
      if (i >= end) throw new Error('string');
      let c = b[i++];
      if (c === 0x5c) {
        if (i >= end) throw new Error('string');
        c = b[i++];
        if (c === 0x0d || c === 0x0a) {
          // Linjefortsættelse
          if (c === 0x0d && i < end && b[i] === 0x0a) i++;
          continue;
        }
        if (c >= 0x30 && c <= 0x37) {
          c -= 0x30;
          for (let k = 0; k < 2 && i < end && b[i] >= 0x30 && b[i] <= 0x37; k++) c = c * 8 + b[i++] - 0x30;
          c &= 0xff;
        } else {
          switch (c) {
            case 0x6e: c = 10; break;
            case 0x72: c = 13; break;
            case 0x74: c = 9; break;
            case 0x62: c = 8; break;
            case 0x66: c = 12; break;
          }
        }
      } else if (c === 0x28) depth++;
      else if (c === 0x29) {
        if (--depth === 0) break;
      } else if (c === 0x0d) {
        if (i < end && b[i] === 0x0a) i++;
        c = 0x0a;
      }
      if (n === out.length) {
        const g = new Uint8Array(n * 2);
        g.set(out);
        out = scratch = g;
      }
      out[n++] = c;
    }
    this.i = i;
    return out.slice(0, n);
  }
}

// ---- Dokument ----

interface ObjStm { data: Uint8Array; first: number; nums: Int32Array; offs: Int32Array; idx?: Map<number, number> }
interface Sv { raw: Value; owner: Dict }
interface Item { v: Value; ft: string | undefined; sv: Sv | undefined; from: Dict | null }
const top = (v: Value): Item => ({ v, ft: undefined, sv: undefined, from: null });

class Doc {
  private base = 0; // position af %PDF-
  private shift = 0; // forskydning der faktisk bruges for xref-offsets
  // xref: type (-1 ukendt, 0 fri, 1 direkte, 2 komprimeret), felt 2, felt 3, revision
  private xt = new Int8Array(0);
  private xa = new Float64Array(0);
  private xg = new Int32Array(0);
  private xr = new Int32Array(0);
  private root: Value | undefined;
  private readonly cache = new Map<number, Value>();
  private readonly stms = new Map<number, ObjStm>();
  private stmBytes = 0;
  private inflated = 0;
  private unlisted: Set<number> | null = null;
  private readonly busy = new Set<number>();
  private readonly seen = new Set<number>();
  private readonly seenD = new Set<Dict>();
  private readonly keys = new Set<number | object>();
  private nodes = 0;
  private over = false;

  constructor(private readonly b: Uint8Array) {
    const h = find(b, PDFH, 0, Math.min(b.length, 1 << 16));
    this.base = this.shift = Math.max(0, h);
    // Sidste startxref; tål affald til sidst
    const sx = rfind(b, STARTXREF, Math.max(0, b.length - (1 << 15)));
    if (sx < 0) throw new Error('startxref');
    this.load(new Parser(b, sx + 9).uint());
  }

  // ---- xref ----

  private at(off: number, ok: (q: number) => boolean): number {
    const a = this.shift + off;
    const alt = this.shift ? off : this.base + off;
    if (ok(a)) return a;
    if (alt !== a && ok(alt)) return alt;
    throw new Error('offset');
  }

  // "n g obj" -> n, ellers -1
  private header(p: Parser): number {
    const n = p.tryUint();
    if (n < 0 || p.tryUint() < 0) return -1;
    p.ws();
    return p.kw('obj') ? n : -1;
  }

  private load(first: number): void {
    const isX = (q: number): boolean => {
      const p = new Parser(this.b, q);
      p.ws();
      return p.kw('xref') || this.header(p) >= 0;
    };
    const isO = (q: number): boolean => this.header(new Parser(this.b, q)) >= 0;
    const done = new Set<number>();
    let off: number | null = first;
    // Nyeste revision først; /Prev-kæde med cyklusbeskyttelse
    for (let rev = 0; off !== null && !done.has(off); rev++) {
      if (rev > 4096) throw new Error('prev');
      done.add(off);
      const q = this.at(off, isX);
      if (rev === 0) this.shift = q - off;
      const p = new Parser(this.b, q);
      p.ws();
      let tr: Dict;
      if (p.kw('xref')) {
        tr = this.table(p, rev);
        // Hybrid: XRefStm udfylder frie/manglende poster i samme revision
        const xs = tr.get('XRefStm');
        if (typeof xs === 'number') this.xstream(new Parser(this.b, this.at(xs, isO)), rev, true);
      } else tr = this.xstream(p, rev, false);
      const crypt = tr.get('Encrypt');
      if (crypt !== undefined && crypt !== null) throw new Error('encrypted');
      const r = tr.get('Root');
      if (this.root === undefined && (r instanceof Ref || r instanceof Map)) this.root = r;
      const prev = tr.get('Prev');
      off = isUint(prev) ? prev : null;
    }
  }

  private grow(n: number): void {
    if (n > MAX_OBJ + 1) throw new Error('xref size');
    const c = Math.min(MAX_OBJ + 1, Math.max(n, this.xt.length * 2, 1024));
    const t = new Int8Array(c).fill(-1);
    t.set(this.xt);
    this.xt = t;
    const a = new Float64Array(c);
    a.set(this.xa);
    this.xa = a;
    const g = new Int32Array(c);
    g.set(this.xg);
    this.xg = g;
    const r = new Int32Array(c);
    r.set(this.xr);
    this.xr = r;
  }

  private put(num: number, t: number, a: number, g: number, rev: number, fill: boolean): void {
    if (num >= this.xt.length) this.grow(num + 1);
    const cur = this.xt[num];
    if (cur !== -1 && !(fill && cur === 0 && this.xr[num] === rev)) return;
    this.xt[num] = t;
    this.xa[num] = a;
    this.xg[num] = g;
    this.xr[num] = rev;
  }

  // Klassisk tabel; tokeniseret, så CR/LF/CRLF og 19-byte poster tåles
  private table(p: Parser, rev: number): Dict {
    for (;;) {
      p.ws();
      if (p.kw('trailer')) break;
      let start = p.uint();
      const cnt = p.uint();
      for (let k = 0; k < cnt; k++) {
        const off = p.uint();
        const gen = p.uint();
        p.ws();
        const c = p.i < p.end ? this.b[p.i++] : 0;
        if (c !== 0x6e && c !== 0x66) throw new Error('xref entry');
        // Kendt fejl: sektion starter ved 1 i stedet for 0
        if (k === 0 && start === 1 && c === 0x66 && off === 0 && gen === 65535) start = 0;
        this.put(start + k, c === 0x6e && off > 0 ? 1 : 0, off, gen, rev, false);
      }
    }
    const tr = p.value(0);
    if (!(tr instanceof Map)) throw new Error('trailer');
    return tr;
  }

  private xstream(p: Parser, rev: number, fill: boolean): Dict {
    if (this.header(p) < 0) throw new Error('xref');
    const d = p.value(0);
    if (!(d instanceof Map) || d.get('Type') !== 'XRef') throw new Error('xref');
    p.ws();
    if (!p.kw('stream')) throw new Error('xref');
    const data = this.decode(new Stream(d, this.dataStart(p.i)), false);
    const w = d.get('W');
    if (!Array.isArray(w) || w.length < 3 || !w.every(isUint)) throw new Error('xref W');
    const [w0, w1, w2] = w as number[];
    const row = w0 + w1 + w2;
    if (row === 0 || w0 > 8 || w1 > 8 || w2 > 8) throw new Error('xref W');
    let idx = d.get('Index');
    if (idx === undefined || idx === null) idx = [0, d.get('Size') ?? 0];
    if (!Array.isArray(idx)) throw new Error('xref Index');
    let pos = 0;
    for (let s = 0; s + 1 < idx.length; s += 2) {
      const st = idx[s];
      const n = idx[s + 1];
      if (!isUint(st) || !isUint(n)) throw new Error('xref Index');
      for (let k = 0; k < n; k++) {
        if (pos + row > data.length) throw new Error('xref data');
        let t = w0 ? 0 : 1, a = 0, g = 0;
        for (let j = 0; j < w0; j++) t = t * 256 + data[pos++];
        for (let j = 0; j < w1; j++) a = a * 256 + data[pos++];
        for (let j = 0; j < w2; j++) g = g * 256 + data[pos++];
        this.put(st + k, t === 1 || t === 2 ? t : 0, a, g, rev, fill);
      }
    }
    return d;
  }

  // ---- Streams ----

  private dataStart(i: number): number {
    const b = this.b;
    let j = i;
    while (b[j] === 32 || b[j] === 9) j++;
    if (b[j] === 13 || b[j] === 10) i = j;
    if (b[i] === 13) i++;
    if (b[i] === 10) i++;
    return i;
  }

  // /Length (evt. indirekte); ved fejl søges "endstream"
  private bounds(s: Stream, ind: boolean): [number, number] {
    const b = this.b;
    const a = s.start;
    let len = s.dict.get('Length');
    if (len instanceof Ref) len = ind ? this.resolve(len) : undefined;
    if (isUint(len) && a + len <= b.length) {
      const p = new Parser(b, a + len);
      p.ws();
      if (p.kw('endstream')) return [a, a + len];
    }
    const e = find(b, ENDSTREAM, a);
    if (e < 0) throw new Error('endstream');
    let z = e;
    if (z > a && b[z - 1] === 10) z--;
    if (z > a && b[z - 1] === 13) z--;
    return [a, z];
  }

  private decode(s: Stream, ind: boolean): Uint8Array {
    const [a, e] = this.bounds(s, ind);
    const r = (v: Value | undefined): Value | undefined => {
      if (!(v instanceof Ref)) return v;
      if (!ind) throw new Error('indirect');
      return this.resolve(v);
    };
    let f = r(s.dict.get('Filter'));
    let pr = r(s.dict.get('DecodeParms'));
    if (Array.isArray(f)) {
      if (f.length > 1) throw new Error('filter');
      f = r(f[0]);
      if (Array.isArray(pr)) pr = r(pr[0]);
    }
    const raw = this.b.subarray(a, e);
    if (f === undefined || f === null) return raw;
    if (f !== 'FlateDecode' && f !== 'Fl') throw new Error('filter');
    return unpredict(new Inflate(raw, MAX_STREAM).run(), pr instanceof Map ? pr : null);
  }

  private objStm(n: number): ObjStm {
    const c = this.stms.get(n);
    if (c) {
      this.stms.delete(n); // senest brugte sidst
      this.stms.set(n, c);
      return c;
    }
    if (n >= this.xt.length || this.xt[n] !== 1) throw new Error('objstm');
    const s = this.getObject(n);
    if (!(s instanceof Stream)) throw new Error('objstm');
    const cnt = this.resolve(s.dict.get('N'));
    const first = this.resolve(s.dict.get('First'));
    if (!isUint(cnt) || !isUint(first) || cnt > 1_000_000) throw new Error('objstm');
    const data = this.decode(s, true);
    if (first > data.length) throw new Error('objstm');
    // Samlet loft, så gentagen udpakning ikke kan løbe løbsk.
    if ((this.inflated += data.length) > Math.max(4 * STM_CACHE, 4 * this.b.length)) throw new Error('budget');
    const p = new Parser(data, 0, first);
    const nums = new Int32Array(cnt);
    const offs = new Int32Array(cnt);
    for (let k = 0; k < cnt; k++) {
      nums[k] = p.uint();
      offs[k] = p.uint();
    }
    const o: ObjStm = { data, first, nums, offs };
    // De ældste strømme smides ud; allerede parsede objekter beholdes.
    this.stmBytes += data.length;
    for (const [k, old] of this.stms) {
      if (this.stmBytes <= STM_CACHE) break;
      this.stms.delete(k);
      this.stmBytes -= old.data.length;
    }
    this.stms.set(n, o);
    return o;
  }

  // ---- Objekter ----

  private getObject(num: number): Value | undefined {
    const c = this.cache.get(num);
    if (c !== undefined) return c;
    if (num >= this.xt.length) return undefined;
    const t = this.xt[num];
    if (t !== 1 && t !== 2) return undefined;
    if (this.busy.has(num)) throw new Error('cycle');
    this.busy.add(num);
    try {
      const v = t === 1 ? this.direct(num) : this.compressed(num);
      this.cache.set(num, v);
      return v;
    } finally {
      this.busy.delete(num);
    }
  }

  private direct(num: number): Value {
    const b = this.b;
    // Objektnummeret ved offset skal passe
    const pos = this.at(this.xa[num], (q) => this.header(new Parser(b, q)) === num);
    const p = new Parser(b, pos);
    this.header(p);
    try {
      const v = p.value(0);
      p.ws();
      return v instanceof Map && p.kw('stream') ? new Stream(v, this.dataStart(p.i)) : v;
    } catch {
      const lim = Math.min(b.length, pos + (1 << 20));
      const e = find(b, ENDOBJ, pos, lim);
      throw new BodyError(b, pos, e < 0 ? lim : e);
    }
  }

  private compressed(num: number): Value {
    const o = this.objStm(this.xa[num]);
    let k = this.xg[num];
    if (k >= o.nums.length || o.nums[k] !== num) {
      if (!o.idx) {
        o.idx = new Map();
        for (let j = o.nums.length - 1; j >= 0; j--) o.idx.set(o.nums[j], j);
      }
      k = o.idx.get(num) ?? -1;
    }
    if (k < 0) throw new Error('objstm index');
    const s = o.first + o.offs[k];
    if (s >= o.data.length) throw new Error('objstm offset');
    try {
      return new Parser(o.data, s).value(0);
    } catch {
      const nx = k + 1 < o.offs.length ? o.first + o.offs[k + 1] : o.data.length;
      throw new BodyError(o.data, s, nx > s ? Math.min(nx, o.data.length) : o.data.length);
    }
  }

  private resolve(v: Value | undefined): Value | undefined {
    for (let k = 0; v instanceof Ref; k++) {
      if (k > 8) throw new Error('ref chain');
      v = this.getObject(v.num);
    }
    return v;
  }

  // Objekter, der står i filen ("n g obj"), men mangler helt i xref. Findes kun ved behov.
  private checkListed(v: Value | undefined): void {
    if (this.isUnlisted(v)) throw new Error('unlisted'); // ufuldstændig xref: lad PDFium skrive filen om
  }

  private isUnlisted(v: Value | undefined): boolean {
    if (!(v instanceof Ref) || (v.num < this.xt.length && this.xt[v.num] !== -1)) return false;
    if (!this.unlisted) {
      const set = (this.unlisted = new Set<number>());
      const b = this.b;
      const OBJ = enc('obj');
      for (let i = find(b, OBJ, 0); i >= 0; i = find(b, OBJ, i + 3)) {
        let q = i;
        const back = (ws: boolean): number => {
          const e = q;
          while (q > 0 && (ws ? CT[b[q - 1]] === WS : b[q - 1] >= 0x30 && b[q - 1] <= 0x39)) q--;
          return e - q;
        };
        if (!back(true) || !back(false) || !back(true)) continue;
        const e = q;
        const len = back(false);
        if (!len || len > 10) continue;
        let num = 0;
        for (let j = q; j < e; j++) num = num * 10 + b[j] - 0x30;
        if (num >= this.xt.length || this.xt[num] === -1) set.add(num);
      }
    }
    return this.unlisted.has(v.num);
  }

  private dict(v: Value | undefined): Dict | null {
    const r = this.resolve(v);
    return r instanceof Map ? r : null;
  }

  private arr(v: Value | undefined): Value[] {
    const r = this.resolve(v);
    return Array.isArray(r) ? r : [];
  }

  // ---- Gennemløb ----

  count(): number {
    const root = this.dict(this.root ?? null);
    if (!root) throw new Error('root');
    this.checkListed(root.get('AcroForm'));
    const af = this.dict(root.get('AcroForm'));
    if (af) this.checkListed(af.get('Fields'));
    if (af) this.walk(this.arr(af.get('Fields')).map(top));
    if (!this.over) this.pages(root.get('Pages'));
    if (this.over) return Math.max(1, this.keys.size);
    const perms = this.dict(root.get('Perms'));
    if (perms) {
      for (const k of ['DocMDP', 'UR', 'UR3']) {
        const r = perms.get(k);
        if (r instanceof Ref && this.isUnlisted(r)) {
          this.keys.add(r.num);
          continue;
        }
        const v = this.resolve(r);
        if (v instanceof Map && signed(v)) this.keys.add(r instanceof Ref ? r.num : v);
      }
    }
    return this.keys.size;
  }

  // Felttræ: arver /FT og /V nedad; fejl her afbryder (forsigtigt)
  private walk(st: Item[]): void {
    for (let it = st.pop(); it; it = st.pop()) {
      const v = it.v;
      if (v instanceof Ref) {
        if (this.seen.has(v.num)) continue;
        this.seen.add(v.num);
      }
      this.checkListed(v);
      const node = this.dict(v);
      if (!node || this.seenD.has(node)) continue;
      this.checkListed(node.get('Kids'));
      this.seenD.add(node);
      if (++this.nodes > MAX_FIELDS) {
        this.over = true;
        return;
      }
      let ft = nm(this.resolve(node.get('FT'))) ?? it.ft;
      const own = node.get('V');
      let sv: Sv | undefined = own !== undefined && own !== null ? { raw: own, owner: node } : it.sv;
      // Opad via /Parent hvis noget mangler og stien ikke dækker forælderen
      if ((ft === undefined || sv === undefined) && has(node, 'Parent') && this.dict(node.get('Parent')) !== it.from) {
        [ft, sv] = this.up(node, ft, sv);
      }
      this.judge(ft, sv);
      for (const k of this.arr(node.get('Kids'))) st.push({ v: k, ft, sv, from: node });
    }
  }

  private up(node: Dict, ft: string | undefined, sv: Sv | undefined): [string | undefined, Sv | undefined] {
    const seen = new Set<Dict>([node]);
    let cur = node;
    for (let k = 0; k < 1024 && (ft === undefined || sv === undefined); k++) {
      this.checkListed(cur.get('Parent'));
      const p = this.dict(cur.get('Parent'));
      if (!p || seen.has(p)) break;
      seen.add(p);
      ft ??= nm(this.resolve(p.get('FT')));
      if (sv === undefined) {
        const v = p.get('V');
        if (v !== undefined && v !== null) sv = { raw: v, owner: p };
      }
      cur = p;
    }
    return [ft, sv];
  }

  // Hver signaturværdi tælles én gang: ref-nummer eller ejer-identitet
  private judge(ft: string | undefined, sv: Sv | undefined): void {
    if (!sv) return;
    const r = sv.raw;
    const key = r instanceof Ref ? r.num : typeof r === 'object' && r !== null ? r : sv.owner;
    if (this.keys.has(key)) return;
    if (ft === 'Sig' && this.isUnlisted(r)) {
      this.keys.add(key); // værdien findes i filen, men ikke i xref: forsigtigt
      return;
    }
    const v = this.resolve(r);
    if (ft === 'Sig' ? signed(v) : v instanceof Map && (has(v, 'ByteRange') || sigType(this.resolve(v.get('Type'))))) this.keys.add(key);
  }

  private pages(root: Value | undefined): void {
    const st: Value[] = [root ?? null];
    const seen = new Set<Dict>();
    for (let x = st.pop(); x !== undefined; x = st.pop()) {
      const n = this.dict(x);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      if (seen.size > MAX_PAGE_NODES) throw new Error('pages');
      for (const k of this.arr(n.get('Kids'))) st.push(k);
      for (const a of this.arr(n.get('Annots'))) {
        this.annot(a);
        if (this.over) return;
      }
    }
  }

  // Widgets der ikke blev nået fra /Fields
  private annot(a: Value): void {
    if (a instanceof Ref && this.seen.has(a.num)) return;
    let d: Dict | null = null;
    try {
      d = this.dict(a);
    } catch (err) {
      // Defekt annotation springes kun over, hvis den ikke ligner et felt
      if (err instanceof BodyError && !err.suspicious()) return;
      throw err;
    }
    if (!d || this.seenD.has(d)) return;
    if (this.resolve(d.get('Subtype')) !== 'Widget' && !has(d, 'FT')) return;
    this.walk([top(a)]);
  }

  private unlistedBetween(from: number, to: number): boolean {
    const s = new TextDecoder('latin1').decode(this.b.subarray(from, to));
    for (const m of s.matchAll(/(?<!\d)(\d{1,10})\s+\d+\s+obj\b/g)) {
      const num = Number(m[1]);
      if (num >= this.xt.length || this.xt[num] === -1) return true;
    }
    return false;
  }

  // Sikkerhedsnet: /ByteRange i et levende, ukomprimeret objekt
  liveSig(): boolean {
    const b = this.b;
    if (b.length >= 2 ** 30) throw new Error('size');
    const hits: number[] = [];
    scanBR(b, (q) => hits.push(q) >= 4096);
    if (hits.length >= 4096) throw new Error('hits');
    // Nøgle = position * 2^23 + objektnummer, sorteret
    const S = 0x800000;
    const live = (n: number): boolean => this.xt[n] === 1 && this.shift + this.xa[n] < b.length;
    let cnt = 0;
    for (let n = 0; n < this.xt.length; n++) if (live(n)) cnt++;
    const keys = new Float64Array(cnt);
    for (let n = 0, j = 0; n < this.xt.length; n++) if (live(n)) keys[j++] = (this.shift + this.xa[n]) * S + n;
    keys.sort();
    const done = new Set<number>();
    const gaps = new Set<number>();
    for (const h of hits) {
      const lim = h * S + (S - 1);
      let lo = 0;
      let hi = keys.length;
      while (lo < hi) {
        const m = (lo + hi) >>> 1;
        if (keys[m] <= lim) lo = m + 1;
        else hi = m;
      }
      if (lo === 0) {
        if (!gaps.has(-1)) {
          gaps.add(-1);
          if (this.unlistedBetween(0, keys.length ? Math.floor(keys[0] / S) : b.length)) return true;
        }
        continue;
      }
      const key = keys[lo - 1];
      const n = key % S;
      // Ligger træffet i et objekt, som xref slet ikke kender, er xref ufuldstændig.
      if (!gaps.has(n)) {
        gaps.add(n);
        const stop = lo < keys.length ? Math.floor(keys[lo] / S) : b.length;
        const end = find(b, ENDOBJ, (key - n) / S, stop);
        if (end >= 0 && this.unlistedBetween(end, stop)) return true;
      }
      if (done.has(n)) continue;
      done.add(n);
      if (this.header(new Parser(b, (key - n) / S)) !== n) throw new Error('live');
      if (deepSig(this.getObject(n))) return true;
    }
    return false;
  }
}

// ---- Rå /ByteRange-scanning ----

// i peger på '/'; navnet (evt. #xx) efterfulgt af '[' eller "n g R"
function byteRangeAt(b: Uint8Array, i: number): boolean {
  const n = b.length;
  let p = i + 1;
  for (let k = 0; k < 9; k++) {
    if (p >= n) return false;
    let c = b[p++];
    if (c === 0x23 && p + 1 < n) {
      const h = HEX[b[p]];
      const l = HEX[b[p + 1]];
      if (h >= 0 && l >= 0) {
        c = h * 16 + l;
        p += 2;
      }
    }
    if (c !== BR[k]) return false;
  }
  if (p < n && CT[b[p]] === 0) return false;
  p = skipWs(b, p, n);
  if (p >= n) return false;
  if (b[p] === 0x5b) return true;
  let q = digits(b, p, n);
  if (q === p || q >= n || CT[b[q]] !== WS) return false;
  p = skipWs(b, q, n);
  q = digits(b, p, n);
  if (q === p) return false;
  p = skipWs(b, q, n);
  return p < n && b[p] === 0x52 && (p + 1 >= n || CT[b[p + 1]] !== 0);
}

function scanBR(b: Uint8Array, hit: (p: number) => boolean): void {
  for (let i = b.indexOf(0x2f); i >= 0; i = b.indexOf(0x2f, i + 1)) {
    const c = b[i + 1];
    if ((c === 0x42 || c === 0x23) && byteRangeAt(b, i) && hit(i)) return;
  }
}

function open(bytes: Uint8Array): [Doc, number] | null {
  try {
    const d = new Doc(bytes);
    return [d, d.count()];
  } catch {
    return null;
  }
}

export function scanSignatures(bytes: Uint8Array): number | null {
  try {
    const r = open(bytes);
    if (!r) return null;
    const [doc, n] = r;
    if (n > 0 || !hasRawByteRange(bytes)) return n;
    try {
      return doc.liveSig() ? 1 : 0;
    } catch {
      return 1;
    }
  } finally {
    if (scratch.length > 1 << 16) scratch = new Uint8Array(1024);
  }
}

export function hasRawByteRange(bytes: Uint8Array): boolean {
  let hit = false;
  scanBR(bytes, () => (hit = true));
  return hit;
}
