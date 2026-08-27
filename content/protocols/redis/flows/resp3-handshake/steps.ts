import type { Flow } from "@/lib/types";

/**
 * Redis — RESP3 client handshake via HELLO 3.
 *
 * A new Redis connection starts in RESP2 mode ("In Redis 6+, connections start
 * in RESP2 mode, so clients implementing RESP2 do not need to updated or
 * changed." — HELLO docs). A client opts into RESP3 by sending `HELLO 3` as its
 * first command; the server answers with a map reply describing itself, and the
 * connection is RESP3 from that point on.
 *
 * Payloads here are modelled with the `raw` payload kind because RESP is a
 * prefix-typed, CRLF-delimited byte protocol — not HTTP, JWT, or XML. The wire
 * dumps show the literal `\r\n` terminators and are split across lines for
 * readability exactly as the RESP specification does; the real write is one
 * contiguous buffer.
 *
 * Both actors are network peers over a TCP socket (no browser/user-agent is
 * involved), so the engine's inferred "direct" channel is correct and is left
 * unset. Self-messages model the client's local parser state change, which the
 * engine renders as the "internal" channel.
 */
const flow: Flow = {
  id: "resp3-handshake",
  protocolId: "redis",
  title: "RESP3 Client Handshake (HELLO 3)",
  summary:
    "A Redis connection opens in RESP2 and upgrades itself: the client sends HELLO 3, the server replies with a RESP3 map of its own properties, and the connection gains RESP3's semantic types and out-of-band push messages — optionally authenticating in the same command.",
  specRefs: [
    {
      label: "Redis serialization protocol (RESP) specification",
      url: "https://redis.io/docs/latest/develop/reference/protocol-spec/",
    },
    {
      label: "RESP spec — Client handshake",
      url: "https://redis.io/docs/latest/develop/reference/protocol-spec/#client-handshake",
    },
    {
      label: "HELLO command reference",
      url: "https://redis.io/docs/latest/commands/hello/",
    },
    {
      label: "RESP3 specification (redis/redis-specifications)",
      url: "https://github.com/redis/redis-specifications/blob/master/protocol/RESP3.md",
    },
    {
      label: "Client-side caching reference — RESP3 invalidation via push messages",
      url: "https://redis.io/docs/latest/develop/reference/client-side-caching/",
    },
  ],
  actors: [
    {
      id: "client",
      label: "Redis Client",
      role: "client",
      description:
        "A client library holding a TCP socket to the server. It owns the RESP parser, so it must know which protocol version the connection is in — the handshake is what tells it.",
    },
    {
      id: "server",
      label: "redis-server",
      role: "resourceServer",
      description:
        "The Redis server. It tracks the negotiated protocol version per connection, so one client's HELLO 3 never affects any other connection.",
    },
  ],
  params: [
    {
      id: "auth-in-hello",
      label: "Authenticate inside HELLO",
      description:
        "Use the optional AUTH clause (HELLO 3 AUTH username password) to authenticate and upgrade the protocol in a single round trip, instead of sending AUTH first.",
      defaultOn: false,
    },
    {
      id: "push-messages",
      label: "Show a RESP3 push message",
      description:
        "After the handshake, enable key tracking and receive an out-of-band `>` push on the same connection — the capability RESP2 cannot express.",
      defaultOn: true,
    },
    {
      id: "legacy-server",
      label: "Server predates HELLO",
      description:
        "Point the same client at a pre-6.0 server that has no HELLO command, to see the error reply and the client's RESP2 fallback.",
      defaultOn: false,
    },
  ],
  steps: [
    {
      id: "tcp-connect",
      from: "client",
      to: "server",
      label: "TCP connect :6379",
      description:
        "RESP is not tied to TCP in principle, but in Redis it is used exclusively over stream-oriented connections — a TCP socket on port 6379 by default, or a Unix socket. Nothing is negotiated at connect time: the connection simply begins in RESP2 mode, which is why every RESP2-only client keeps working against a Redis 6+ server without changes.",
    },
    {
      id: "hello-3",
      from: "client",
      to: "server",
      label: "HELLO 3",
      excludes: ["auth-in-hello"],
      description:
        "The RESP spec's advice is that new connections should begin the session by calling HELLO. Commands are sent as a RESP array of bulk strings — the command name first, then its arguments — so `HELLO 3` is a 2-element array. `protover` is the only argument here; it is optional for HELLO in general, but required if any other option is given.",
      payload: {
        kind: "raw",
        label: "client -> server (still RESP2 framing)",
        content: [
          "*2\\r\\n",
          "$5\\r\\nHELLO\\r\\n",
          "$1\\r\\n3\\r\\n",
        ].join("\n"),
        annotations: [
          {
            target: "*2",
            note: "Array of 2 elements. Clients always send commands as an array of bulk strings; `*` is the array type byte, and 2 is the element count.",
          },
          {
            target: "$5",
            note: "Bulk string of 5 bytes, i.e. `$<length>\\r\\n<data>\\r\\n`. Length prefixing is what makes RESP binary-safe and fast to parse — no scanning or escaping needed.",
          },
          {
            target: "3",
            note: "The `protover` argument: the RESP version to switch to (2 or 3). Sent as the ASCII bulk string \"3\", not as an integer type — request arrays contain only bulk strings.",
          },
          {
            target: "\\r\\n",
            note: "CRLF is the protocol terminator and always separates parts. The dump is split across lines for readability (as the spec does); the actual write is the single contiguous buffer `*2\\r\\n$5\\r\\nHELLO\\r\\n$1\\r\\n3\\r\\n`.",
          },
        ],
      },
    },
    {
      id: "hello-3-auth",
      from: "client",
      to: "server",
      label: "HELLO 3 AUTH default ****",
      requires: ["auth-in-hello"],
      description:
        "The full syntax is HELLO [protover [AUTH username password] [SETNAME clientname]]. The AUTH clause authenticates the connection in addition to switching protocol version, which — per the HELLO docs — \"makes calling AUTH before HELLO unnecessary when setting up a new connection\". That saves a round trip on every pooled connection. HELLO carries the `no_auth` command flag, so it is accepted on an unauthenticated connection.",
      payload: {
        kind: "raw",
        label: "client -> server (still RESP2 framing)",
        content: [
          "*5\\r\\n",
          "$5\\r\\nHELLO\\r\\n",
          "$1\\r\\n3\\r\\n",
          "$4\\r\\nAUTH\\r\\n",
          "$7\\r\\ndefault\\r\\n",
          "$15\\r\\ns3cr3t-p4ssw0rd\\r\\n",
        ].join("\n"),
        annotations: [
          {
            target: "default",
            note: "The ACL username. Setting it to \"default\" authenticates against a server using the older `requirepass` mechanism rather than ACLs — the pre-6.0 single-password model.",
          },
          {
            target: "s3cr3t-p4ssw0rd",
            note: "Illustrative only. The password crosses the wire in cleartext unless the connection is wrapped in TLS — RESP itself provides no confidentiality.",
          },
          {
            target: "SETNAME",
            note: "The other optional clause (not used here) sets the connection name, equivalent to CLIENT SETNAME. Both clauses require `protover` to be present.",
          },
        ],
      },
    },
    {
      id: "hello-unknown-command",
      from: "server",
      to: "client",
      direction: "back",
      label: "-ERR unknown command 'HELLO'",
      requires: ["legacy-server"],
      description:
        "HELLO was added in Redis 6.0. A server older than that has no such command, so it answers with a generic error — which the spec calls out as the way a client \"can easily detect a server that is only able to speak RESP2\". A related but distinct case: if the server does know HELLO but the requested version is too high (say HELLO 4), it replies `-NOPROTO sorry, this protocol version is not supported.` and the client may retry with a lower version.",
      payload: {
        kind: "raw",
        label: "server -> client (simple error)",
        content: "-ERR unknown command 'HELLO'\\r\\n",
        annotations: [
          {
            target: "-",
            note: "The simple error type byte. Errors are `-<message>\\r\\n`; clients should treat them as exceptions rather than as string replies.",
          },
          {
            target: "ERR",
            note: "The error prefix — the first uppercase word, a Redis convention rather than part of RESP. It lets a client branch on the error kind without parsing the message. `NOPROTO` is the prefix for an unsupported protocol version.",
          },
        ],
      },
    },
    {
      id: "resp2-fallback",
      from: "client",
      to: "client",
      label: "Fall back to RESP2",
      requires: ["legacy-server"],
      description:
        "The handshake is designed to fail softly: a failed HELLO leaves the connection in the RESP2 mode it started in, so the client can simply proceed and use RESP2. Nothing needs to be torn down. This is also true of a rejected AUTH clause — the HELLO docs note that with invalid credentials the command \"may return an error, perform no action and remain in RESP2 mode\".",
    },
    {
      id: "hello-3-reply",
      from: "server",
      to: "client",
      direction: "back",
      label: "%7 map reply (now RESP3)",
      excludes: ["legacy-server"],
      description:
        "A successful HELLO reply is a map reply. This is the first RESP3-typed data on the connection: RESP2 has no map type and would have flattened this into a 14-element array of alternating keys and values. The spec makes `server`, `version`, and `proto` mandatory for every RESP3 implementation; Redis additionally emits `id`, `mode`, `role`, and `modules`.",
      payload: {
        kind: "raw",
        label: "server -> client (RESP3 map)",
        content: [
          "%7\\r\\n",
          "$6\\r\\nserver\\r\\n$5\\r\\nredis\\r\\n",
          "$7\\r\\nversion\\r\\n$5\\r\\n7.4.2\\r\\n",
          "$5\\r\\nproto\\r\\n:3\\r\\n",
          "$2\\r\\nid\\r\\n:127\\r\\n",
          "$4\\r\\nmode\\r\\n$10\\r\\nstandalone\\r\\n",
          "$4\\r\\nrole\\r\\n$6\\r\\nmaster\\r\\n",
          "$7\\r\\nmodules\\r\\n*0\\r\\n",
        ].join("\n"),
        annotations: [
          {
            target: "%7",
            note: "The RESP3 map type: `%<number-of-entries>\\r\\n` followed by two RESP values per entry. 7 entries = 14 following values. This type is the headline reason to speak RESP3 — HGETALL and friends return a real map, so client libraries no longer need per-command logic to rebuild a hash from a flat array.",
          },
          {
            target: "server",
            note: "Mandatory field. \"redis\" (or another software name, for RESP3-speaking servers that are not Redis itself).",
          },
          {
            target: "version",
            note: "Mandatory field. The server's version string, as a bulk string.",
          },
          {
            target: "proto",
            note: "Mandatory field, and the one to check: the protocol version now in effect for this connection. Seeing `:3` confirms the upgrade succeeded. Note the value is an integer type (`:`), not a string.",
          },
          {
            target: "id",
            note: "The connection's numeric ID — the same identifier used by CLIENT ID and by the REDIRECT option of CLIENT TRACKING.",
          },
          {
            target: "mode",
            note: "\"standalone\", \"sentinel\", or \"cluster\". Useful for a client deciding whether to enable cluster routing.",
          },
          {
            target: "role",
            note: "\"master\" or \"replica\" — enough for a client to avoid sending writes to a replica.",
          },
          {
            target: "*0",
            note: "`modules` is an array of loaded modules, empty here. Note it stays an array, not a set — RESP3 adds types but does not retype everything.",
          },
        ],
      },
    },
    {
      id: "switch-parser",
      from: "client",
      to: "client",
      label: "Connection is now RESP3",
      excludes: ["legacy-server"],
      description:
        "The upgrade is per-connection state on both sides, not a server setting: other connections to the same server stay on RESP2. From here the client's parser must handle the types RESP3 adds — null `_`, boolean `#`, double `,`, big number `(`, bulk error `!`, verbatim string `=`, map `%`, attribute `|`, set `~`, and push `>`. Replies can now differ by protocol version, which is why each command's reference documents RESP2 and RESP3 return types separately.",
      payload: {
        kind: "raw",
        label: "RESP3 type bytes the parser must now accept",
        content: [
          "_\\r\\n                     null            (RESP2: $-1 or *-1)",
          "#t\\r\\n                    boolean true",
          ",1.23\\r\\n                 double          (also ,inf ,-inf ,nan)",
          "(3492890328409238509\\r\\n   big number",
          "!21\\r\\nSYNTAX invalid syntax\\r\\n   bulk error",
          "=15\\r\\ntxt:Some string\\r\\n       verbatim string",
          "%2\\r\\n...                  map             (RESP2: flat array)",
          "|1\\r\\n...                  attribute       (out-of-band metadata)",
          "~3\\r\\n...                  set             (RESP2: array)",
          ">2\\r\\n...                  push            (out-of-band data)",
        ].join("\n"),
        annotations: [
          {
            target: "_",
            note: "RESP2 encoded null two different ways — `$-1\\r\\n` for a bulk string and `*-1\\r\\n` for an array. RESP3 collapses both into one null type; the spec describes the RESP2 duality as \"a redundancy that added zero semantical value\".",
          },
          {
            target: "|",
            note: "Attributes look exactly like a map but are NOT part of the reply — they are auxiliary data describing the value that follows. A client must read them, keep them aside, and carry on reading the actual reply.",
          },
          {
            target: ">",
            note: "Push is the one type that breaks the request-response model. Pushed data may appear before or after a reply, or with no command in flight at all — but never nested inside another type.",
          },
        ],
      },
    },
    {
      id: "client-tracking-on",
      from: "client",
      to: "server",
      label: "CLIENT TRACKING on",
      requires: ["push-messages"],
      excludes: ["legacy-server"],
      description:
        "Connections start without tracking enabled, so this is an explicit opt-in. It asks the server to remember which keys this connection has read and to notify it when they change — the server-assisted client-side caching feature. The server replies `+OK` (a plain RESP2-compatible simple string; RESP3 does not retype it).",
      payload: {
        kind: "raw",
        label: "client -> server",
        content: [
          "*3\\r\\n",
          "$6\\r\\nCLIENT\\r\\n",
          "$8\\r\\nTRACKING\\r\\n",
          "$2\\r\\non\\r\\n",
        ].join("\n"),
        annotations: [
          {
            target: "CLIENT",
            note: "A container command: the first TWO bulk strings form the command name (CLIENT TRACKING). The spec allows for this — \"The first (and sometimes also the second) bulk string in the array is the command's name.\"",
          },
          {
            target: "on",
            note: "Default tracking mode: the server records the keys this connection reads in its global invalidation table. The alternative BCAST mode subscribes to key prefixes instead and costs the server no per-key memory.",
          },
        ],
      },
    },
    {
      id: "invalidate-push",
      from: "server",
      to: "client",
      direction: "back",
      label: "> invalidate (unsolicited)",
      requires: ["push-messages"],
      excludes: ["legacy-server"],
      description:
        "Some other connection wrote to a key this client had read, so the server pushes an invalidation — with no command outstanding from this client. This is the concrete payoff of the handshake: under RESP3 invalidation messages arrive as push messages on the very same connection. RESP2 cannot do this; it \"lacks the ability to multiplex different kind of information in the same connection\", so a RESP2 client needs a second connection subscribed to the special `__redis__:invalidate` Pub/Sub channel, with CLIENT TRACKING on REDIRECT <client-id> pointing at it. Single-connection delivery also removes a race: because ordering is known, an invalidation can never overtake the reply it should have invalidated.",
      payload: {
        kind: "raw",
        label: "server -> client (out-of-band push)",
        content: [
          ">2\\r\\n",
          "$10\\r\\ninvalidate\\r\\n",
          "*1\\r\\n$7\\r\\nuser:42\\r\\n",
        ].join("\n"),
        annotations: [
          {
            target: ">2",
            note: "The push type byte. Encoded exactly like an array but with `>` instead of `*`, which is what lets a client tell an unsolicited message apart from a command reply. Clients should dispatch these to a callback, not to whoever is awaiting a reply.",
          },
          {
            target: "invalidate",
            note: "The push kind. Under RESP2 the equivalent arrives as a 3-element Pub/Sub `message` on `__redis__:invalidate` — a compatibility trick, since it is only ever delivered to the one redirected connection, not to every subscriber.",
          },
          {
            target: "*1",
            note: "An array of keys, not a single key — so one message can invalidate a group. A null here instead of an array means a full flush (FLUSHALL / FLUSHDB): drop the whole local cache.",
          },
        ],
      },
    },
  ],
};

export default flow;
