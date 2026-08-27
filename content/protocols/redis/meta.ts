import type { ProtocolMeta } from "@/lib/types";

const meta: ProtocolMeta = {
  id: "redis",
  name: "Redis RESP3",
  // Closest canonical bucket: the HELLO handshake is where a Redis connection
  // authenticates (its optional AUTH clause replaces a separate AUTH command).
  // The wire-protocol flavor lives in `subtype`.
  category: "Authentication",
  subtype: "Wire Protocol",
  summary:
    "The Redis Serialization Protocol (RESP) is the wire format every Redis client speaks over TCP. Connections start in RESP2; the HELLO command negotiates RESP3, which adds semantic reply types and out-of-band server pushes — and can authenticate the connection in the same round trip.",
  order: 8,
};

export default meta;
