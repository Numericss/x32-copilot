// Minimal OSC 1.0 encoder/decoder: just what the X32 speaks
// (int32 'i', float32 'f', string 's', blob 'b').

function pad4(n) {
  return (n + 3) & ~3;
}

function encodeString(str) {
  const raw = Buffer.from(str, 'utf8');
  const out = Buffer.alloc(pad4(raw.length + 1)); // null-terminated, padded
  raw.copy(out);
  return out;
}

function encodeBlob(bytes) {
  const out = Buffer.alloc(4 + pad4(bytes.length));
  out.writeInt32BE(bytes.length, 0);
  Buffer.from(bytes).copy(out, 4);
  return out;
}

/**
 * Encode an OSC message.
 * @param {string} address e.g. "/ch/01/mix/fader"
 * @param {{type:'i'|'f'|'s'|'b', value:any}[]} args
 */
export function encode(address, args = []) {
  const parts = [encodeString(address), encodeString(',' + args.map((a) => a.type).join(''))];
  for (const a of args) {
    switch (a.type) {
      case 'i': {
        const b = Buffer.alloc(4);
        b.writeInt32BE(Math.round(a.value), 0);
        parts.push(b);
        break;
      }
      case 'f': {
        const b = Buffer.alloc(4);
        b.writeFloatBE(a.value, 0);
        parts.push(b);
        break;
      }
      case 's':
        parts.push(encodeString(String(a.value)));
        break;
      case 'b':
        parts.push(encodeBlob(a.value));
        break;
      default:
        throw new Error(`Unsupported OSC type '${a.type}'`);
    }
  }
  return Buffer.concat(parts);
}

function readString(buf, offset) {
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  const str = buf.toString('utf8', offset, end);
  return { value: str, next: pad4(end + 1) };
}

/**
 * Decode an OSC message. Returns { address, args: [{type, value}] } or null.
 */
export function decode(buf) {
  try {
    const addr = readString(buf, 0);
    if (!addr.value.startsWith('/')) return null; // bundles are not used by the X32
    if (addr.next >= buf.length) return { address: addr.value, args: [] };
    const tags = readString(buf, addr.next);
    if (!tags.value.startsWith(',')) return { address: addr.value, args: [] };
    let off = tags.next;
    const args = [];
    for (const t of tags.value.slice(1)) {
      switch (t) {
        case 'i':
          args.push({ type: 'i', value: buf.readInt32BE(off) });
          off += 4;
          break;
        case 'f':
          args.push({ type: 'f', value: buf.readFloatBE(off) });
          off += 4;
          break;
        case 's': {
          const s = readString(buf, off);
          args.push({ type: 's', value: s.value });
          off = s.next;
          break;
        }
        case 'b': {
          const len = buf.readInt32BE(off);
          args.push({ type: 'b', value: buf.subarray(off + 4, off + 4 + len) });
          off += 4 + pad4(len);
          break;
        }
        case 'T':
          args.push({ type: 'T', value: true });
          break;
        case 'F':
          args.push({ type: 'F', value: false });
          break;
        case 'N':
          args.push({ type: 'N', value: null });
          break;
        default:
          return { address: addr.value, args }; // unknown tag: stop parsing
      }
    }
    return { address: addr.value, args };
  } catch {
    return null;
  }
}

/** X32 meter blobs: int32 LE count, then count float32 LE values. */
export function decodeMeterBlob(blob) {
  if (!blob || blob.length < 4) return [];
  const count = blob.readInt32LE(0);
  const n = Math.min(count, Math.floor((blob.length - 4) / 4));
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = blob.readFloatLE(4 + i * 4);
  return out;
}

export function encodeMeterBlob(values) {
  const b = Buffer.alloc(4 + values.length * 4);
  b.writeInt32LE(values.length, 0);
  values.forEach((v, i) => b.writeFloatLE(v, 4 + i * 4));
  return b;
}
