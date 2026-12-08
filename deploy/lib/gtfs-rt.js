// Zero-dependency GTFS-Realtime (v2.0) protobuf wire decoder for Cloudflare Pages Functions.
// Hardened against truncated/malformed feeds (clamped bounds + strict forward-progress check)
// and decodes negative 10-byte int32 varints cleanly via low 32-bit sign conversion.

function readVarint(buf, pos, end) {
  let lo = 0;
  let hi = 0;
  let shift = 0;
  const start = pos;
  while (pos < end) {
    const b = buf[pos++];
    if (shift < 28) {
      lo |= (b & 0x7f) << shift;
    } else if (shift === 28) {
      lo |= (b & 0x0f) << 28;
      hi |= (b & 0x70) >>> 4;
    } else if (shift < 64) {
      hi |= (b & 0x7f) << (shift - 32);
    }
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (pos - start > 10) throw new Error("varint too long");
  }
  if (pos === start) throw new Error("unexpected EOF in varint");
  const uval = (hi >>> 0) * 4294967296 + (lo >>> 0);
  return [uval, pos, lo | 0];
}

function skipField(buf, pos, end, wire) {
  if (wire === 0) return readVarint(buf, pos, end)[1];
  if (wire === 1) return Math.min(end, pos + 8);
  if (wire === 2) {
    const [len, next] = readVarint(buf, pos, end);
    return Math.min(end, next + len);
  }
  if (wire === 5) return Math.min(end, pos + 4);
  throw new Error(`unsupported wire type ${wire}`);
}

const td = new TextDecoder();
const readStr = (buf, s, e) => td.decode(buf.subarray(s, Math.min(e, buf.length)));

function readLenSlice(buf, pos, end) {
  const [len, next] = readVarint(buf, pos, end);
  if (len < 0 || next > end) throw new Error("bad length-delimited field");
  const sliceEnd = Math.min(end, next + len);
  return [next, sliceEnd];
}

function parseTripDescriptor(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      const val = readStr(buf, s, e);
      if (field === 1) out.tripId = val;
      else if (field === 5) out.routeId = val;
      else if (field === 2) out.startTime = val;
      else if (field === 3) out.startDate = val;
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos, end);
      pos = p2;
      if (field === 6) out.directionId = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parseVehicleDescriptor(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      const val = readStr(buf, s, e);
      if (field === 1) out.id = val;
      else if (field === 2) out.label = val;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parsePosition(buf, dv, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 5 && pos + 4 <= end) {
      const v = dv.getFloat32(pos, true);
      pos += 4;
      if (field === 1) out.lat = v;
      else if (field === 2) out.lon = v;
      else if (field === 3) out.bearing = v;
      else if (field === 5) out.speed = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parseVehiclePosition(buf, dv, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      if (field === 1) out.trip = parseTripDescriptor(buf, s, e);
      else if (field === 2) out.pos = parsePosition(buf, dv, s, e);
      else if (field === 7) out.stopId = readStr(buf, s, e);
      else if (field === 8) out.vehicle = parseVehicleDescriptor(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos, end);
      pos = p2;
      if (field === 3) out.stopSeq = v;
      else if (field === 4) out.status = v;
      else if (field === 5) out.timestamp = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parseStopTimeEvent(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      const [v, p2, s32] = readVarint(buf, pos, end);
      pos = p2;
      if (field === 1) out.delay = s32; // signed int32 handles 10-byte negative varints
      else if (field === 2) out.time = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parseStopTimeUpdate(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      if (field === 2) out.arrival = parseStopTimeEvent(buf, s, e);
      else if (field === 3) out.departure = parseStopTimeEvent(buf, s, e);
      else if (field === 4) out.stopId = readStr(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos, end);
      pos = p2;
      if (field === 1) out.stopSeq = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

function parseTripUpdate(buf, start, end) {
  const out = { stopTimeUpdates: [] };
  let pos = start;
  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      if (field === 1) out.trip = parseTripDescriptor(buf, s, e);
      else if (field === 2) out.stopTimeUpdates.push(parseStopTimeUpdate(buf, s, e));
      else if (field === 3) out.vehicle = parseVehicleDescriptor(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos, end);
      pos = p2;
      if (field === 4) out.timestamp = v;
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }
  return out;
}

export function decodeFeedMessage(arrayBuffer) {
  const buf = new Uint8Array(arrayBuffer);
  const end = buf.length;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  let timestamp = 0;
  const entities = [];

  while (pos < end) {
    const prev = pos;
    const [tag, p1] = readVarint(buf, pos, end);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [s, e] = readLenSlice(buf, pos, end);
      pos = e;
      if (field === 1) {
        let hp = s;
        while (hp < e) {
          const hprev = hp;
          const [ht, hp1] = readVarint(buf, hp, e);
          hp = hp1;
          const hf = ht >>> 3;
          const hw = ht & 7;
          if (hf === 3 && hw === 0) {
            const [ts, hp2] = readVarint(buf, hp, e);
            timestamp = ts;
            hp = hp2;
          } else {
            hp = skipField(buf, hp, e, hw);
          }
          if (hp <= hprev) break;
        }
      } else if (field === 2) {
        const ent = {};
        let ep = s;
        while (ep < e) {
          const eprev = ep;
          const [et, ep1] = readVarint(buf, ep, e);
          ep = ep1;
          const ef = et >>> 3;
          const ew = et & 7;
          if (ew === 2) {
            const [es, ee] = readLenSlice(buf, ep, e);
            ep = ee;
            if (ef === 1) ent.id = readStr(buf, es, ee);
            else if (ef === 3) ent.tripUpdate = parseTripUpdate(buf, es, ee);
            else if (ef === 4) ent.vehicle = parseVehiclePosition(buf, dv, es, ee);
          } else {
            ep = skipField(buf, ep, e, ew);
          }
          if (ep <= eprev) break;
        }
        entities.push(ent);
      }
    } else {
      pos = skipField(buf, pos, end, wire);
    }
    if (pos <= prev) break;
  }

  return { timestamp, entities };
}
