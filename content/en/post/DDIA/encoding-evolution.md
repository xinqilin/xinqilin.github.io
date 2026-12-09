---
title: "Encoding and Evolution: Forward and Backward Compatibility, JSON, Protobuf, Avro, and the Four Paths Data Flows Through"
description: "DDIA series Part 1-3: starting from a Driver App release where old and new formats could not read each other, this post covers forward and backward compatibility, JSON pitfalls, Protobuf and Avro evolution rules, and what each data path needs."
sourceHash: "d562b7f81af2"
---

> **DDIA series** Part 1-3 | Previous: [Data Models and Query Languages](/en/post/ddia/data-models/) | Next: [Replication](/en/post/ddia/replication/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [1-2 Data Models and Query Languages](/en/post/ddia/data-models/). For Protobuf and API versioning in practice, see [REST, gRPC, and GraphQL](/en/post/systemdesign/rest-grpc-graphql/) in the System Design series; for schema registry compatibility checks, see [Testing at Scale](/en/post/systemdesign/testing-at-scale/); for expand-contract on tables, see [CI/CD and Deployment Strategies](/en/post/systemdesign/cicd-deployment/).

## In brief

In the second half of year two, the logistics platform's Driver App shipped a new version that takes a photo at delivery as proof of receipt. App store updates take weeks to spread, and some drivers' phones never update automatically. The backend uses rolling deployments, so for a while every release has old and new versions running side by side.

```diagram
title: Two weeks of the Driver App release
actors: OLD Old app | NEW New app | API Scan API | DB PostgreSQL | SYN Search sync
NEW -> API: Delivered, with photo
  The new app adds two fields to the delivery scan: the file key of the receipt photo and the location accuracy. The Scan API was switched to the new version first, so it knows these two fields.
API -> DB: Write new event
  The scan event's content is stored as JSON in the event table (the system of record set in 1-2).
OLD -> API: Delivered, no photo
  Drivers who have not updated send scans without a photo, as before.
API --> OLD: 400 photo missing [danger]
  The new API made the photo required, so every delivery from the old app is rejected. The app keeps the failed scans on the phone and resends them, and the backlog grows. New code cannot read old data: backward compatibility is broken.
DB -> SYN: Reads new event
  The service that syncs events to support search is still the old version. It parses events with Jackson 2's default settings and throws an exception on any field it does not recognize.
pause SYN: Stuck on one event [danger]
  It keeps retrying the same event, every later event is blocked, and the state support agents see in search is two hours old. Old code cannot read new data: forward compatibility is broken.
API --> OLD: Photo now optional [ok]
  The fix: the photo becomes optional, and deliveries without one are flagged so the depot retakes the photo.
SYN -> DB: Skips unknown fields [ok]
  The sync service now skips fields it does not recognize. Afterward the platform team set a rule: new code must read old data, and old code must read new data, because both versions will always be online at the same time.
```

This post in brief:

- **Old and new versions always coexist**: rolling deployments, mobile app updates, rollbacks, and data written to the database years ago. So compatibility must go both ways: **backward compatibility** means new code can read old data, and **forward compatibility** means old code can read new data
- **The key to forward compatibility is the field you do not understand**: it must not break the reader, and it must not be lost when the data is written back
- **The format decides the rules of evolution**: JSON relies on an agreement between writer and reader; Protobuf relies on field numbers; Avro relies on the reader getting the writer's schema. Java's built-in serialization is only suitable for staying inside one process
- **The path the data takes decides which direction of compatibility you need**: databases, service calls, workflows, and messages each have different writers, readers, and time gaps

## Key ideas

### Compatibility in two directions

| | Backward compatibility | Forward compatibility |
|---|---|---|
| Meaning | New code reads old data | Old code reads new data |
| When it happens | After the new version goes live, it reads data written by the old version and requests from old app versions | Old nodes still running during a rolling deployment, a rollback after deployment, an old app receiving a response from a new server |
| Usually done by | New fields get a default value, used when reading old data that lacks the field | Ignore fields you do not recognize and keep them when writing back; for a removed field, old code must cope with its absence |
| The harder part | Volume: you must read every old format that still exists | It has to be written in advance: old code is already deployed and cannot be changed |

Backward compatibility is easier because the person writing the new code knows what the old format looks like. Forward compatibility requires old code to have been written **in advance** to say "it's fine if I don't understand this".

### Built-in language serialization

Java's `Serializable` and Python's pickle are the easiest to use, but they have many problems:

- **Tied to a language**: other languages cannot read the data, so systems get locked into one language
- **Security**: deserialization creates arbitrary classes based on the data, so reading attacker-controlled data can lead to arbitrary code execution (CWE-502: Deserialization of Untrusted Data)
- **Versioning**: when the class changes and `serialVersionUID` no longer matches, deserialization throws `InvalidClassException`; there are no rules for old and new versions to read each other
- **Performance and size**: neither is a design goal

The rule: use it only inside one process and one version. For data put into a cache or database, or sent over the network, use an encoding with a well-defined format.

### JSON, XML, and CSV

Text formats are human-readable and every language can read them, which makes them the most common formats for exchanging data between systems. Their problems are in the details:

- **Numbers**: JSON does not distinguish integers from floating-point numbers and does not specify precision. RFC 8259 notes that only integers within ±(2⁵³−1) are guaranteed to be consistent across implementations. JavaScript's `Number` is a double-precision float, so integers beyond `Number.MAX_SAFE_INTEGER` (9,007,199,254,740,991) are silently altered. Send 64-bit IDs as strings; Protobuf's JSON mapping also encodes `int64` as a string
- **Binary data**: it can only be wrapped in Base64, which turns every 3 bytes into 4 characters, a third larger
- **Schemas are optional**: JSON Schema can describe a format, but by default it is **open**: fields that are not listed are allowed (`additionalProperties` allows them by default). Open is good for forward compatibility; a closed schema with `additionalProperties` set to `false` makes old code reject a new field as soon as it sees one
- **CSV has no schema**: the meaning of each column depends entirely on order and convention, and the escaping of commas and newlines differs between implementations

Binary JSON formats such as MessagePack, CBOR, and BSON are smaller and faster to parse, but every record still carries all the field names, so the savings are limited.

### Protocol Buffers: the field number is the identity

Protobuf first defines a schema in a `.proto` file, then generates code for each language. The encoded data has **no field names**, only field numbers, types, and values. All the evolution rules revolve around the numbers:

- **Adding a field**: use a new number. Old code skips numbers it does not recognize; proto3 keeps unknown fields when parsing and writes them out again when serializing, so nothing is lost when data passes through old code
- **Removing a field**: mark both the number and the name `reserved`, and **never reuse it**. Reuse makes old and new code interpret the same bytes with different meanings, and no error is raised
- **Renaming**: the binary format is unaffected because the data holds only numbers; but Protobuf's JSON format uses field names, so a rename is incompatible
- **Changing a type**: `int32`, `int64`, `uint32`, `uint64`, and `bool` are compatible with each other, but if a value does not fit it is truncated, as with a C++ cast
- **No required fields**: in proto3 a field that was not read takes its default value (0, empty string), so "not sent" and "sent as 0" cannot be told apart; declare the field `optional` to tell them apart

Field numbers 1 to 15 take only one byte in the field header, so keep them for the most common fields. The maximum field number is 536,870,911, and 19,000 to 19,999 are reserved for Protobuf itself.

### Avro: decode with the writer's schema

Avro data does not even contain field numbers, only values laid out in schema order, so you **must have the schema used at write time to decode it**. The reader can have its own schema, and the two need not be identical; at read time Avro does schema resolution:

- Fields are **matched by name**, and the order can differ
- A field the writer has and the reader does not: ignored
- A field the reader has and the writer does not: filled from the default value in the reader's schema; with no default, it is an error
- Renaming: the reader uses aliases to map the old name

So Avro's rule is: **only add or remove fields that have a default value**. Where the writer's schema comes from depends on the situation:

- **Large files**: an object container file stores a schema in the file header, and the following millions of records all use it
- **Records in a database**: each record carries a schema version number, and the schema for each version is stored separately
- **Kafka messages**: Confluent's format is one byte of 0 followed by a 4-byte schema ID, and the reader uses the ID to fetch the schema from the schema registry
- **Network connections**: the two sides exchange schemas when the connection is set up

Avro's strength is that **the schema can be generated by code**: convert a database table's structure directly into an Avro schema, and fields map by name, with no one having to assign numbers by hand as in Protobuf.

### Format comparison

| Format | What the data carries | Add a field | Remove a field | Rename | Common incidents |
|---|---|---|---|---|---|
| Java serialization | Class name and fields | Depends on `serialVersionUID` | Depends on `serialVersionUID` | Not possible | Old data unreadable after deployment; deserialization vulnerabilities |
| JSON | Field names and values | Reader must ignore unknown fields | Reader must handle the field missing | Equivalent to remove then add | Large integers altered; new fields dropped on write-back |
| Protobuf | Field number, type, and value | Use a new number | `reserved`, never reuse | No effect on binary | Reusing a number |
| Avro | Values only | Must have a default | Must have a default | Reader uses an alias | Cannot find the writer's schema |

Binary formats with a schema have a few more benefits: the data is smaller; the schema is itself documentation and always matches the code; and before deployment you can automatically check whether a new schema is compatible with the old one. The schema registry's default compatibility mode is `BACKWARD`: the new schema can read data written by the previous version, so **upgrade consumers first**, then let producers write the new format; `FORWARD` is the reverse, upgrading producers first.

### Four paths data flows through

Who writes, who reads, and how far apart in time decide which direction of compatibility you need.

**1. Through the database**

Writing to a database is like writing a letter to your future self. Data outlives code: today's code must still read records written five years ago.

- **During a rolling deployment**: data written by the new version may be read right away by an old version that has not updated yet, so the data in the database must also be forward compatible
- **Read, modify, write back**: old code reads a record into an old-version object, changes one field, and writes the whole thing back, and the field the new version added is gone. This is the most common and least noticeable forward-compatibility incident
- **No need to rewrite everything**: when adding a field, let old data read as null or the default (review scenario 4 in 1-2) and fill it in when old-format data is read; rewriting hundreds of millions of records is expensive
- **Archives**: backups and exports to a data warehouse can be encoded all at once with the latest schema. Avro's container files and Parquet both store the schema in the file, so it is still readable years later

**2. Through service calls**

REST and RPC make a remote call look like a local function, but a network call is fundamentally different from a local call:

- A local call either succeeds or fails; a network call can also **time out**, and you do not know whether the other side did the work
- A retry can make the same action happen twice, so you need idempotency (see [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/) and [Timeouts, Retries, Backoff, and Jitter](/en/post/systemdesign/timeout-retry-backoff/))
- Latency is not fixed; parameters must be encoded into bytes first; the two ends may be in different languages, and the types must match

For compatibility, the server usually upgrades first and the client later: **requests must be backward compatible** (the new server reads requests from old clients), and **responses must be forward compatible** (old clients read responses from the new server). A public API cannot force clients to upgrade and often has to maintain several versions at once: the version can go in the URL or a header, or the server can remember which version each account uses. For how services find each other and how traffic is distributed, see [Service Discovery](/en/post/systemdesign/service-discovery/) and [Load Balancing in Depth](/en/post/systemdesign/load-balancing/).

**3. Through workflows**

A flow has several steps (charge, ship, notify), and any machine can crash in the middle. **Durable execution** (for example Temporal and Restate) works like this: the engine records the result of each step; after a machine crashes, another machine re-runs the flow's code, and steps that already completed take their results from the record instead of being called again.

- **The flow's code must be deterministic**: on replay it has to take exactly the same path, so it cannot use random numbers or the current time directly, and it cannot call external systems directly from the flow
- **Changing the flow's code needs versioning**: in-flight flows were recorded with the old code, and if the new code takes a different path on replay, it fails. Temporal's Java SDK uses `Workflow.getVersion` to let the old and new paths coexist
- **A step can still run twice**: if the machine crashes after a step finishes but before the result is recorded, the step runs again, so calls to external systems must carry an idempotency key

For long flows across services and compensation, see [Sagas and the Outbox Pattern](/en/post/systemdesign/saga-outbox/).

**4. Through messages**

A message broker sits between producers and consumers: it can buffer, redeliver, and broadcast one-to-many, and each side deploys on its own without waiting for the other.

- Producers and consumers upgrade independently, so messages in old and new formats will always be mixed together
- Kafka retains messages, so a consumer that re-reads may hit the old format from several months ago
- A consumer that reads a message, processes it, and sends it on must keep the fields it does not recognize, or downstream will never receive them
- Messages in actor frameworks (Akka, Orleans, Erlang/OTP) travel between nodes, and rolling upgrades have the same problem

For delivery semantics and duplicate consumption, see [Pub/Sub and Delivery Semantics](/en/post/systemdesign/pubsub-delivery-semantics/).

## Architecture

### How real systems handle evolution

| System | Where the schema lives | Evolution rule | Worth knowing |
|---|---|---|---|
| Protobuf / gRPC | `.proto` files, compiled into the code | By field number | proto3 keeps unknown fields; the JSON format goes by field name |
| Avro + Confluent Schema Registry | The registry; messages carry a 4-byte schema ID | Match by name, rely on defaults | Default is `BACKWARD`, upgrade consumers first |
| JSON + OpenAPI / JSON Schema | API docs or schema files | Rules between writer and reader | JSON Schema allows extra fields by default |
| Parquet | The file's footer | Depends on the reading engine | Still readable years after archiving |
| Temporal | The flow's code and event history | Deterministic replay | Change a flow with `Workflow.getVersion` |
| Jackson | Java classes | By field name | `FAIL_ON_UNKNOWN_PROPERTIES` is on by default in Jackson 2, off by default from Jackson 3 |

The last row is half the cause of this incident: the search sync service was still on Jackson 2's default settings.

### What the logistics platform decided

| Data flow | Writers and readers | Decision |
|---|---|---|
| Driver App → Scan API | App versions lag by weeks to months | Keep JSON. New fields are always optional; every request carries the app version, and the API records traffic per version; the API decides the oldest supported version, and anything below it must update |
| Scan events (database) | Written once, read for many years | Events carry `schema_version`; the reading code handles every version that still exists; for a new format, deploy readers first, then writers |
| Between internal services | Each team deploys on its own | gRPC + Protobuf; CI checks that no field number is removed or reused |
| Merchant API | Cannot force merchants to upgrade | REST + OpenAPI; adding only optional fields does not bump the version, and only incompatible changes open a new version; IDs are always strings |
| Archive and analytics | Read years later | Export to Parquet, with the schema traveling with the file |

Why not switch the Driver App to Protobuf too? This incident was not caused by the format: making the photo required and failing on unknown fields would happen with Protobuf as well. Traffic between the app and the API is small, and JSON is easy to debug, so setting the rules clearly and adding compatibility tests is a better deal than changing the format.

## Review scenarios

### 1. Parcel IDs on the tracking page do not match (logistics)

The platform switched parcel IDs to 64-bit distributed IDs (see [Distributed IDs](/en/post/systemdesign/distributed-id/)). After launch, the parcel tracking web page occasionally shows someone else's parcel, or finds nothing; the same API called from Postman is completely correct.

<details>
<summary>Suggested answer</summary>

In the JSON the API returns, the ID is a number. The browser's `JSON.parse` parses it into a JavaScript `Number`, a double-precision float, and an integer above 2⁵³ is rounded to the nearest representable value. The front end then queries with this altered ID and finds another parcel or nothing. Postman shows the raw text, so it looks fine.

Fix: always encode 64-bit IDs as strings in outward-facing JSON. Protobuf's JSON mapping handles `int64` the same way.

</details>

### 2. After a deployment, nothing in the cache can be read (e-wallet)

The wallet stores member data in Redis using Java's built-in serialization. After a field was added to the member class, a deployment produced a flood of `InvalidClassException`, and database reads suddenly multiplied several times.

<details>
<summary>Suggested answer</summary>

The class did not declare `serialVersionUID` explicitly, so adding a field changed the automatically computed value, and the new code could not read the cache written by the old version; during the rolling deployment, the old code could not read what the new version wrote either. Every read failed and fell back to the database, which is a cache avalanche.

Fix: use a format with explicit rules, such as JSON or Protobuf, where new fields may be absent and unknown fields can be ignored; for an incompatible format change, put a version number in the key so old and new versions each read their own. Also, if Redis is compromised, Java deserialization is another path to arbitrary code execution (CWE-502).

</details>

### 3. Support changed an address, and the delivery window disappeared (logistics)

The merchant API added a "preferred delivery window", stored in the `jsonb` of the merchant's original order (1-2). Later, recipients kept complaining: they had asked for an evening delivery but it arrived during the day. On investigation, all these orders had had their address changed by support.

<details>
<summary>Suggested answer</summary>

The support portal is old code: it reads the order JSON into an old Java class, changes the address, and serializes the whole object back. The old class has no "preferred delivery window" field, so it was ignored on read and gone on write. Ignoring unknown fields kept it from breaking, but that is not enough; it must keep them when writing back:

```java
public class MerchantOrder {
    private String address;
    private final Map<String, Object> unknownFields = new LinkedHashMap<>();

    @JsonAnySetter
    public void putUnknownField(String name, Object value) {
        unknownFields.put(name, value);
    }

    @JsonAnyGetter
    public Map<String, Object> getUnknownFields() {
        return unknownFields;
    }

    // getter / setter for address omitted
}
```

A more direct approach is to update only the field that changed, for example with PostgreSQL's `jsonb_set`, instead of writing the whole document back. proto3 keeps unknown fields by default.

</details>

### 4. Scooters suddenly keep reporting overheating (scooter sharing)

The scooter units report in Protobuf. Half a year ago an engineer deleted the unused field 7 (location accuracy); this time, adding battery temperature reused number 7. The day after the new firmware was pushed, operations found that over a thousand scooters that had not updated were judged to have overheated batteries and were disabled automatically.

<details>
<summary>Suggested answer</summary>

Old firmware still sends location accuracy in field 7. The new server interpreted that value as battery temperature. Both have the same type, so decoding raised no error; the meaning was just completely wrong.

When you delete a field, keep the number and the name so the compiler blocks reuse:

```proto
message Telemetry {
  reserved 7;
  reserved "gps_accuracy";
  float battery_temp = 12;
}
```

Then add a compatibility check in CI that compares the old and new `.proto` and refuses the merge if a number is deleted or reused.

</details>

### 5. The schema registry rejected the new schema (scooter sharing)

Ride events go into Kafka as Avro, and the registry uses the default compatibility mode. An engineer added a required field `promo_code` to the ride event, and registering the new schema was rejected. The engineer wants to switch the compatibility mode to `NONE` to ship first.

<details>
<summary>Suggested answer</summary>

The default `BACKWARD` requires the new schema to read data written by the previous version. Old events have no `promo_code` and the new schema gives no default, so reading old data would fail, and the registry rejects it. Switching to `NONE` just moves the error to production, where it will blow up when a consumer re-reads old events.

Fix: give `promo_code` a default value (for example, declare it as a union `["null", "string"]` with default `null`). Deployment order also follows what `BACKWARD` requires: upgrade consumers first, then let producers write the new format.

</details>

### 6. All in-flight refund flows fail (e-wallet)

Refunds run as Temporal workflows. To prevent fraud, an engineer added a risk check step at the very start of the flow. After deployment, every refund flow that started before the deployment is stuck, with a nondeterminism error.

<details>
<summary>Suggested answer</summary>

When an in-flight flow is replayed, the new code's first step is the risk check, but the first step recorded in the event history is the old step. The two do not match, so the engine reports a nondeterminism error.

Fix: use a version so the old and new paths coexist; old flows finish on the old path, and only new flows do the risk check:

```java
int version = Workflow.getVersion("fraud-check", Workflow.DEFAULT_VERSION, 1);
if (version >= 1) {
    activities.checkFraud(refundId);
}
activities.refund(refundId);
```

Remove the old path once all the old flows have ended. Also, steps like `refund` that call external systems can run more than once, so they must carry an idempotency key.

</details>

## Design: the communication format for scooter units

Conditions (fictional):

- 20,000 scooters; the scooter units connect over a cellular network and traffic is billed by volume
- Firmware is updated over the air (OTA) in batches, taking six weeks from the first scooter to the last; scooters with a poor signal may fall several versions behind
- Scooter units send location, battery level, and events to the server; the server sends commands such as unlock, lock, ring, and speed limit to the scooter units
- The new scooter model adds a helmet lock; old scooters do not have one
- Unlock must be tied to payment: pre-authorize first, then unlock; if the unlock fails, cancel the pre-authorization

Question: which encoding do you choose? Which compatibility does each direction need? How does a new command reach old firmware? How should the unlock flow work so that we never charge the money without unlocking?

<details>
<summary>Suggested solution</summary>

**Encoding: Protobuf**

- Traffic costs money, and Protobuf is much smaller than JSON; it has a schema, and its evolution rules are explicit
- Put the field-number rules in CI: only add, `reserved` on delete, never reuse

**Scooter unit to server: backward compatibility**

- The server must read every firmware version still running out there, so the server is always deployed first and firmware is pushed afterward
- When a scooter unit connects, it first sends a handshake message: firmware version and a **capability list** (whether it has a helmet lock, which commands it supports)
- The server records the number of scooters on each firmware version; scooters below the oldest supported version are taken out of service and updated by maintenance staff

**Server to scooter unit: forward compatibility**

- Old firmware will receive messages from the new server, so it must ignore fields it does not recognize
- A new command does not rely on old firmware "ignoring" it: the server decides from the capability list whether it can send the command, and does not send it if unsupported. Commands use `oneof`, and when old firmware receives a command it does not recognize, it replies "not supported" instead of silently doing nothing
- The basis is the capability list, not the version number: the same firmware version may be installed on different hardware

**Unlock flow: durable execution**

- The flow: pre-authorize → send the unlock command → wait for the scooter unit to confirm (with a timeout) → on success, start billing; on failure or timeout, cancel the pre-authorization
- Every command carries a unique ID, and the scooter unit remembers the IDs it handled recently, so a resend does not unlock twice; the pre-authorization and its cancellation also carry idempotency keys
- When changing the flow, use versions so in-flight flows finish on the old path

**When conditions change**

- A fleet of only a few hundred scooters and traffic not billed: JSON is enough, and easier to debug
- Buying scooter units from several vendors at once: define the platform's own schema, with one adapter layer per vendor so no vendor's format enters the core system
- Regulation requires keeping raw reports for several years: archive the raw messages together with the schema version, so they can still be decoded years later

</details>

Once the format can evolve, the next problem comes from hardware: the primary database's machine crashes in the early hours of a Sunday, and the standby in the one-primary, one-standby setup takes over, but the last few seconds of scans are gone. Part 2 moves to multiple machines. Next: [Replication](/en/post/ddia/replication/), starting from this failover.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 5 (further reading; the community Chinese translation led by Vonng: [Chapter 5](https://ddia.vonng.com/ch5/) (in Chinese))
- IETF, [RFC 8259: The JavaScript Object Notation (JSON) Data Interchange Format](https://www.rfc-editor.org/rfc/rfc8259#section-6), Section 6 (Numbers)
- MDN, [Number.MAX_SAFE_INTEGER](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER)
- JSON Schema, [Understanding JSON Schema: object (additionalProperties)](https://json-schema.org/understanding-json-schema/reference/object#additionalproperties)
- Protocol Buffers, [Language Guide (proto 3)](https://protobuf.dev/programming-guides/proto3/), [ProtoJSON Format](https://protobuf.dev/programming-guides/json/)
- Apache Avro, [Specification 1.12.0](https://avro.apache.org/docs/1.12.0/specification/) (Schema Resolution, Aliases, Object Container Files)
- Confluent, [Schema Evolution and Compatibility](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html), [Formats, Serializers, and Deserializers (wire format)](https://docs.confluent.io/platform/current/schema-registry/fundamentals/serdes-develop/index.html)
- MITRE, [CWE-502: Deserialization of Untrusted Data](https://cwe.mitre.org/data/definitions/502.html)
- Java SE 21, [`java.io.Serializable`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/io/Serializable.html)
- Jackson, [Jackson Release 3.0](https://github.com/FasterXML/jackson/wiki/Jackson-Release-3.0) (changes to defaults)
- Temporal, [Workflow Definition: Deterministic constraints](https://docs.temporal.io/workflow-definition#deterministic-constraints), [Versioning (Java SDK)](https://docs.temporal.io/develop/java/versioning)
