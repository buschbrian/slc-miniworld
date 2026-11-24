// Zero-dependency GTFS-Realtime (v2.0) protobuf wire decoder for Cloudflare Pages Functions.
// Decodes FeedMessage -> VehiclePosition and TripUpdate messages without npm packages.

function readVarint(buf, pos) {
  let lo = 0;
  let hi = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    if (shift < 28) {
      lo |= (b & 0x7f) << shift;
    } else if (shift === 28) {
      lo |= (b & 0x0f) << 28;
      hi |= (b & 0x70) >>> 4;
    } else {
      hi |= (b & 0x7f) << (shift - 32);
    }
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return [(hi >>> 0) * 4294967296 + (lo >>> 0), pos];
}

function skipField(buf, pos, wire) {
  if (wire === 0) return readVarint(buf, pos)[1];
  if (wire === 1) return pos + 8;
  if (wire === 2) {
    const [len, next] = readVarint(buf, pos);
    return next + len;
  }
  if (wire === 5) return pos + 4;
  return buf.length;
}

const td = new TextDecoder();

function readStr(buf, start, end) {
  return td.decode(buf.subarray(start, end));
}

function readFloat32(dv, pos) {
  return dv.getFloat32(pos, true);
}

function parseTripDescriptor(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const val = readStr(buf, p2, p2 + len);
      pos = p2 + len;
      if (field === 1) out.tripId = val;
      else if (field === 5) out.routeId = val;
      else if (field === 2) out.startTime = val;
      else if (field === 3) out.startDate = val;
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (field === 6) out.directionId = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parseVehicleDescriptor(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const val = readStr(buf, p2, p2 + len);
      pos = p2 + len;
      if (field === 1) out.id = val;
      else if (field === 2) out.label = val;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parsePosition(buf, dv, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 5 && pos + 4 <= end) {
      const v = readFloat32(dv, pos);
      pos += 4;
      if (field === 1) out.lat = v;
      else if (field === 2) out.lon = v;
      else if (field === 3) out.bearing = v;
      else if (field === 5) out.speed = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parseVehiclePosition(buf, dv, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const s = p2;
      const e = p2 + len;
      pos = e;
      if (field === 1) out.trip = parseTripDescriptor(buf, s, e);
      else if (field === 2) out.pos = parsePosition(buf, dv, s, e);
      else if (field === 7) out.stopId = readStr(buf, s, e);
      else if (field === 8) out.vehicle = parseVehicleDescriptor(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (field === 3) out.stopSeq = v;
      else if (field === 4) out.status = v;
      else if (field === 5) out.timestamp = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parseStopTimeEvent(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (field === 1) out.delay = v > 2147483647 ? v - 4294967296 : v;
      else if (field === 2) out.time = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parseStopTimeUpdate(buf, start, end) {
  const out = {};
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const s = p2;
      const e = p2 + len;
      pos = e;
      if (field === 2) out.arrival = parseStopTimeEvent(buf, s, e);
      else if (field === 3) out.departure = parseStopTimeEvent(buf, s, e);
      else if (field === 4) out.stopId = readStr(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (field === 1) out.stopSeq = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

function parseTripUpdate(buf, start, end) {
  const out = { stopTimeUpdates: [] };
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const s = p2;
      const e = p2 + len;
      pos = e;
      if (field === 1) out.trip = parseTripDescriptor(buf, s, e);
      else if (field === 2) out.stopTimeUpdates.push(parseStopTimeUpdate(buf, s, e));
      else if (field === 3) out.vehicle = parseVehicleDescriptor(buf, s, e);
    } else if (wire === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (field === 4) out.timestamp = v;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

export function decodeFeedMessage(arrayBuffer) {
  const buf = new Uint8Array(arrayBuffer);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  let timestamp = 0;
  const entities = [];

  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const s = p2;
      const e = p2 + len;
      pos = e;
      if (field === 1) {
        // FeedHeader: field 3 is timestamp
        let hp = s;
        while (hp < e) {
          const [ht, hp1] = readVarint(buf, hp);
          hp = hp1;
          const hf = ht >>> 3;
          const hw = ht & 7;
          if (hf === 3 && hw === 0) {
            const [ts, hp2] = readVarint(buf, hp);
            timestamp = ts;
            hp = hp2;
          } else {
            hp = skipField(buf, hp, hw);
          }
        }
      } else if (field === 2) {
        // FeedEntity
        const ent = {};
        let ep = s;
        while (ep < e) {
          const [et, ep1] = readVarint(buf, ep);
          ep = ep1;
          const ef = et >>> 3;
          const ew = et & 7;
          if (ew === 2) {
            const [elen, ep2] = readVarint(buf, ep);
            const es = ep2;
            const ee = ep2 + elen;
            ep = ee;
            if (ef === 1) ent.id = readStr(buf, es, ee);
            else if (ef === 3) ent.tripUpdate = parseTripUpdate(buf, es, ee);
            else if (ef === 4) ent.vehicle = parseVehiclePosition(buf, dv, es, ee);
          } else {
            ep = skipField(buf, ep, ew);
          }
        }
        entities.push(ent);
      }
    } else {
      pos = skipField(buf, pos, wire);
    }
  }

  return { timestamp, entities };
}
