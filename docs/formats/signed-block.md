# The signed block

What a published block is when it leaves a computer: its fields, the bytes a
signature covers, what travels beside them, and the statements that tie a
signature to a person. The same document covers a change's envelope and the
profile card. It is written so that someone can build a second implementation
from this text, together with [identity.md](identity.md), which holds the keys,
the statements, the removals and the signing rule that this format builds on.

The first implementation is `packages/identity`, which this document calls the
reference code. The types are in
`packages/shared/src/types/published.ts`, and the checks that need no key are in
`packages/shared/src/published-format.ts`. An instance stores a published block,
serves it as JSON at its address and draws it as a page
([instance-api.md](instance-api.md)). Nothing in Aleph's apps publishes one yet,
so the rules here about what a publisher chooses to send are for code that isn't
written.

Every example here is invented and comes from the test vectors, so its keys,
signatures and fingerprints are real.

## What travels

A signed block is a JSON object with these members.

| Member   | Holds                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `block`  | The block's body. The signature and the fingerprint cover all of it.                                                                              |
| `sig`    | The ed25519 signature of the body by the signer's device, as 128 lowercase hex characters.                                                        |
| `signer` | `{ device, statement }`: the device's public key (64 lowercase hex characters) and the statement in which a person's key vouches for that device. |
| `grant`  | Optional. The statement in which the key the block is published under lets the signer's person publish under it.                                  |

`signer` is an object, `signer.statement` has a statement's shape, and a `grant`
that is present has one too, even beside a block whose grant nobody reads: `v` is
`1`, `purpose` is a string, `issuer` and `subject` are 64 lowercase hex
characters, `issued_at` is a time and `sig` is 128 lowercase hex characters. A
`grant` of `null`, of a string or with one of these missing or misshapen makes
the whole value `malformed`, and so does such a `signer.statement`. Every number
in `signer.statement`, inside a member the reader doesn't know too, is an integer
from 0 to 2^53 - 1, and every string and member name in it is well-formed text,
because a carrier keeps a statement and serves it by itself. Which purpose lets a person publish is checked where
the grant is read (`bad-grant`). No signature covers a
member of the outer object other than `block`. A reader accepts one it doesn't
know and takes nothing from it.

This is a row, "Book the ferry", that Ana signed on her desktop computer:

```json
{
  "block": {
    "v": 1,
    "id": "019b4f2a-7c00-7000-8000-000000000001",
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "content": "Book the ferry",
    "created_at": "2026-12-10T09:00:00Z",
    "updated_at": "2026-12-10T09:30:00Z",
    "published_at": "2026-12-23T10:15:00Z"
  },
  "sig": "c12b9d1f5fbe60629b599725837bbae6a7a934057d8386b14214b435cc4bc5b2fa911fedbd740e53bcf19a9b3b15d23464b2d89ddbcb88e9be73de2d1a18f101",
  "signer": {
    "device": "a19e243b68c894969618de08a73f0b0eb26cab4b5e8d6de3f3fde13fd2638051",
    "statement": {
      "v": 1,
      "purpose": "device",
      "issuer": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
      "subject": "a19e243b68c894969618de08a73f0b0eb26cab4b5e8d6de3f3fde13fd2638051",
      "issued_at": "2026-12-01T09:00:00Z",
      "sig": "8ee7a885388b565c88bb4fccf77f5af0a208fd73cfdc209032bd7aea2d9a3077acfada444d1652271e5f84f0e2c792043e10929382ae3fe0ee381ca67ee8c700"
    }
  }
}
```

## The block's fields

| Field                      | Type and encoding                                                                | Holds                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `v`                        | the integer `1`                                                                  | The format's version.                                                                         |
| `id`                       | 1 to 128 characters from `0-9 A-Z a-z . _ : -`, but not `.` or `..`              | The block's `:ID:`. With `author` it makes the block's address, `author:id`.                  |
| `author`                   | 64 lowercase hex characters                                                      | The public key the block is published under: a person's key, or the key of a shared node.     |
| `content`                  | a string, which may be empty                                                     | The row's text, in the inline syntax of the org file.                                         |
| `kind`                     | optional: a lowercase letter, then up to 31 lowercase letters, digits or hyphens | The block's `:KIND:` when it has one, such as `code` or `quote`.                              |
| `children`                 | optional: a list of ids, at least one, none twice                                | The published rows under the block, in their order. Each id follows the rule of `id`.         |
| `properties`               | optional: a list, at least one item, of `{ name, values }`                       | The block's fields that hold values, in the order of its Properties table.                    |
| `created_at`, `updated_at` | `2026-12-23T10:15:00Z`                                                           | The block's two times in the workspace.                                                       |
| `published_at`             | the same form                                                                    | The time the writer gives this version when it signs it. It orders two versions of one block. |

In `properties`, `name` is a string of at least one character, the field's name
as its author sees it, and `values` is a list of at least one
`{ type, raw, refBlockId }`. `type` follows the rule of `kind`, `raw` is a
string, and `refBlockId`, which only a value that is a node has, follows the rule
of `id`.

No id is `.` or `..`, in `id`, in `children` or in `refBlockId`. An instance
serves a block at an address that ends in its id, and a URL reads either one,
percent-encoded too, as a step in the path, so the request would reach another
address.

A time is ISO 8601 in UTC with whole seconds, and it names a date that exists, so
`2026-02-30T10:00:00Z` is refused and so is a time with milliseconds.

Six rules hold across the whole body.

- A field that says nothing is left out. `null` is refused in every field of the
  table above and in `type`, `raw` and `refBlockId`, and so is an empty list in
  `children`, `properties` or `values`.
- Every number anywhere in the body, inside a field the reader doesn't know too,
  is an integer from 0 to 2^53 - 1 (9007199254740991). A number is judged by its
  value, so `1.0` in a JSON text reads as `1`. A field's number travels as text,
  such as `"4.5"`.
- Every string and every member name in the body is well-formed text, with no
  half of a surrogate pair, because a half has no bytes to sign.
- No member is named `__proto__`, anywhere in the value: the body, `signer`, its
  `statement`, `grant` and the outer object, at any depth. A JSON parser reads it
  as a member like any other, and code that copies the object can lose it,
  signature and all.
- A field the reader doesn't know is kept, and the signature is checked over it
  with everything else. This holds inside `properties` and `values` as well.
- The body has a canonical form, which is described under "What the signature
  covers".

A block names what it holds, and no block names a parent. A parent's signature
therefore covers which rows it has and in what order, and a row that sits in two
places needs no special case. The ids in `children` and `refBlockId` are read
against the block's `author`, so they carry no key of their own.

### What Aleph's writer puts in a body

Two apps that publish the same row should make the same bytes, or one version
would have two fingerprints. `publishedBlock` in the reference code writes a body
this way.

- It writes `v`, `id`, `author`, `content` and the three times, and it cuts each
  time down to the whole second.
- It leaves out a `kind` that is `null` or empty, an empty `children`, a property
  with no values, and `properties` when no property is left.
- It writes a value as `type`, `raw` and, when it is a string that isn't empty,
  `refBlockId`. Nothing else of a value travels, and neither does the row's
  `:ORIGIN:`.
- It throws when the result fails the check of the shape.

Text is signed as the workspace holds it, and nothing normalises it.

### Text and links

`content` is Org's inline syntax, with emphasis, inline code and links. The
publishing step that decides which links stay isn't written. The instance's page
draws a published block. These are the rules that both follow.

- A link to a block that the same author has published stays
  `[[id:<id>][label]]`.
- A link to a block that isn't published travels as its label, as plain text. No
  id of an unpublished block leaves the workspace, because an id that Aleph makes
  holds the time its block was made.
- A reader shows a link it can't resolve as its label.

### Values

`raw` is the text the workspace holds: a number as it was typed (`"4.5"`), a date
as its value string (`"2026-10-08"`, `"2026-10-08T14:00"`, or a range joined by
`/`), a boolean as `"true"` or `"false"`, and anything else as its text in the
same inline syntax as `content`. A date's time of day is the wall-clock time of
the workspace and names no zone. The publishing step sends a value that is an
unpublished node as its `raw` text, with no `refBlockId`.

The check of the shape tests that `type` is a lowercase word and that `raw` is a
string, and it tests nothing about what they say. A reader treats a `type` it
doesn't know as text, shows a `raw` it can't read as its `type` as text too, and
shows a `kind` it doesn't know as a plain row.

A page with two rows under it, a link to another published block and four fields
has this body:

```json
{
  "v": 1,
  "id": "019b4f2a-7c00-7000-8000-000000000002",
  "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
  "content": "Plan the *autumn* walk with [[id:019b4f2a-7c00-7000-8000-000000000009][the harbour list]], and buy tickets at [[https://example.org/ferries][the ferry office]]",
  "children": ["019b4f2a-7c00-7000-8000-000000000003", "019b4f2a-7c00-7000-8000-000000000004"],
  "properties": [
    {
      "name": "Rating",
      "values": [
        {
          "type": "number",
          "raw": "4.5"
        }
      ]
    },
    {
      "name": "When",
      "values": [
        {
          "type": "date",
          "raw": "2027-01-08T14:00/2027-01-08T15:30"
        }
      ]
    },
    {
      "name": "Booked",
      "values": [
        {
          "type": "boolean",
          "raw": "true"
        }
      ]
    },
    {
      "name": "Meet at",
      "values": [
        {
          "type": "free",
          "raw": "Harbour office",
          "refBlockId": "019b4f2a-7c00-7000-8000-000000000009"
        }
      ]
    }
  ],
  "created_at": "2026-12-10T09:00:00Z",
  "updated_at": "2026-12-10T09:30:00Z",
  "published_at": "2026-12-23T10:15:00Z"
}
```

## What the signature covers

The signature covers these bytes, in UTF-8: the line `aleph-sig-v1`, the line
`block`, and the RFC 8785 canonical JSON of `block` with every field in it. The
three parts are joined by a newline, with no newline after the last. This is the
signing rule of [identity.md](identity.md) with the purpose `block`. For the row
above the bytes are:

```
aleph-sig-v1
block
{"author":"0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013","content":"Book the ferry","created_at":"2026-12-10T09:00:00Z","id":"019b4f2a-7c00-7000-8000-000000000001","published_at":"2026-12-23T10:15:00Z","updated_at":"2026-12-10T09:30:00Z","v":1}
```

Canonical JSON sorts the keys by UTF-16 code unit, prints numbers as ECMAScript
prints them, escapes strings as `JSON.stringify` does and adds no white space.
It has no form for a number that isn't finite, for `undefined`, for a hole in a
list, for a function, a symbol, a bigint or an object that isn't plain, or for a
string or a key that holds half of a surrogate pair. A body with no canonical
form is `malformed`. The reference code also answers `malformed` for a body
nested more than about ten thousand levels deep, which it can't write, and for a
value in memory that holds itself, which no JSON text can be.

## The fingerprint

A block's fingerprint is the SHA-256 of the canonical JSON of `block`, with no
`aleph-sig-v1` line or purpose line in front, written as 64 lowercase hex
characters. It names one exact version of one block, and it leaves out who
signed. The fingerprint of the row above is
`e6113370c3a6fda6b7cbfb1da1b4afc4e889fc7a68918f91261d615a0d2b9dff`.

| What changes                                                    | The signature | The fingerprint | The address                        |
| --------------------------------------------------------------- | ------------- | --------------- | ---------------------------------- |
| Any field of the body, a field the reader doesn't know included | fails         | changes         | changes only with `id` or `author` |
| The same body signed again by another of the person's devices   | a new one     | the same        | the same                           |
| The same text published again later, with a new `published_at`  | a new one     | changes         | the same                           |

A fingerprint covers one block. The rows under a page are blocks of their own, so
a page's fingerprint stays the same while the text of one of its rows changes.

## The statements

Every signed document is a JSON body, a purpose, and a signature over the bytes
of the signing rule.

| Document          | Purpose          | Signed with                        | Says                                               |
| ----------------- | ---------------- | ---------------------------------- | -------------------------------------------------- |
| Device statement  | `device`         | a person's key                     | This device signs as this person.                  |
| Device removal    | `device-removal` | a person's key                     | This device no longer does.                        |
| Publishing grant  | `publish-grant`  | the key a block is published under | This person publishes under this key.              |
| Block             | `block`          | a device's key                     | This is the block, at this version.                |
| Change            | `change`         | a device's key                     | These bytes are this person's change to this room. |
| Profile card      | `profile`        | a device's key                     | This is the name the author shows.                 |
| Unpublish request | `unpublish`      | a device's key                     | This address holds nothing from this time on.      |
| Name claim        | `handle`         | a device's key                     | This key goes by this name on this instance.       |
| Leaving           | `handle-release` | a device's key                     | This key has left this instance.                   |

The last three are read by an instance, and [instance-api.md](instance-api.md)
describes them.

A device never signs under `device`, `device-removal`, `device-holder`,
`publish-grant`, `device-request`, `device-request-proof` or
`device-approval-seal`. A reader refuses a device's signature under any of them,
even when the signature verifies. A device signs blocks, changes and profile
cards under `block`, `change` and `profile`, and an instance's three documents
under `unpublish`, `handle` and `handle-release`.

A check walks one chain: the `author` key, then the grant when there is one, then
the person's key, then the device statement, then the device's key, then the
signature. For a person's own block the first two links are one key.

### The publishing grant

A grant is a statement like the ones in [identity.md](identity.md), with
`{ v, purpose, issuer, subject, issued_at, sig }`. `v` is `1`, `purpose` is
`publish-grant`, `issuer` is the key that blocks are published under, `subject`
is the member's own key, and `sig` is the issuer's signature, under the purpose
`publish-grant`, of every other field, one the reader doesn't know included. A
grant names no node, so it covers everything published under its issuer's key. A
shared node that several people publish therefore has a key of its own. A grant
has no end yet, because it carries no expiry and nothing removes one.

Here is a row of a shared node that Bea signed on her laptop. The node's key is
the block's `author`, Bea's key is the `issuer` of her device statement, and the
grant joins the two:

```json
{
  "block": {
    "v": 1,
    "id": "019b4f2a-7c00-7000-8000-000000000005",
    "author": "47f19c6a447db2b21f216b5a04e6e9c792f23d80757eb5b2d17f6d7b0122c081",
    "content": "Second-hand shops by the river",
    "created_at": "2026-12-10T09:00:00Z",
    "updated_at": "2026-12-10T09:30:00Z",
    "published_at": "2026-12-23T10:15:00Z"
  },
  "sig": "ea1df8d90a417ee466fd55d1aff81f3737588a1b89076d3a6178b9564c9155206072712550ea94def944b98728853b39c304c32f506e5568c14e955e7bb68e0e",
  "signer": {
    "device": "93fb5e76bcee14c56f1c66007bbbbfe0dc2fe8c8717f4bb2c9310210ace58656",
    "statement": {
      "v": 1,
      "purpose": "device",
      "issuer": "1afea65b22d7384e860438900729145b3512413ea610f9b3ad213997962bcbf4",
      "subject": "93fb5e76bcee14c56f1c66007bbbbfe0dc2fe8c8717f4bb2c9310210ace58656",
      "issued_at": "2026-12-01T09:00:00Z",
      "sig": "e125c611833941c54a6e70878dbaebf6b94654df67fb102c8f621ceb6927f66d2832503868250d37ea8425d64d6a31ef55aedd7237d74bd46f6c138aa3c9d50e"
    }
  },
  "grant": {
    "v": 1,
    "purpose": "publish-grant",
    "issuer": "47f19c6a447db2b21f216b5a04e6e9c792f23d80757eb5b2d17f6d7b0122c081",
    "subject": "1afea65b22d7384e860438900729145b3512413ea610f9b3ad213997962bcbf4",
    "issued_at": "2026-12-01T09:00:00Z",
    "sig": "175d2073557646db489663f7aea93cb1301bc6e4285017cc55206dee9357cd8dc4d4ee7d16cdd2b03cf410fe7f5892271a294835231d1095dc6b71b570e42606"
  }
}
```

## The check of a block

The check answers that the block passes, or one of eight reasons for refusing it.
The steps run in this order, and the first that fails gives the answer.

1. The value is an object whose `block` is an object with an integer `v`.
   Otherwise the answer is `malformed`.
2. `block.v` is `1`. Otherwise `unknown-version`.
3. The shape is right (the fields, the members beside the body and the four rules
   above), and the body has a canonical form. Otherwise `malformed`.
4. The signature is checked against its proof, as
   [identity.md](identity.md) describes, with the purpose `block`:
   - `signer.statement`, whose shape step 3 has checked, verifies under its own
     `issuer`, and its purpose is `device`. Otherwise `bad-statement`.
   - `statement.subject` equals `signer.device`. Otherwise `wrong-device`.
   - `sig` verifies under `signer.device` over the signing bytes. Otherwise
     `bad-signature`.
   - No removal of this device by this issuer is known. Otherwise `removed`.
5. When the statement's `issuer`, who is the person that signed, equals
   `block.author`, the block passes. A grant beside it is not read.
6. Otherwise there is a `grant`, or the answer is `no-grant`. The grant is a
   statement that verifies under its own `issuer`, its purpose is
   `publish-grant`, its `issuer` equals `block.author`, and its `subject` equals
   the person that signed. Otherwise `bad-grant`.

A block and a profile card share steps 4 to 6, which are `checkActsFor` in the
reference code.

A block that passes answers with its `author`, the `signer` (the person whose
device signed), the `device` and the fingerprint. For a person's own block
`author` and `signer` are the same key. For a version of a shared node they
differ.

A removal counts when its purpose is `device-removal`, its `issuer` equals the
statement's `issuer`, its `subject` equals `signer.device`, and its own
signature verifies. A removal signed by anyone else, or with a broken signature,
changes nothing. No date is compared, because a removed computer can write any
time into what it signs, so a block dated before the removal is refused too. A
reader that has heard of no removal accepts the same block.

The check takes the removals as an argument, and gathering them is the caller's
duty. For each signature the caller asks every carrier it can reach for the
removal of that signer, looked up by key (the statement's `issuer` and the
proof's `device`), and adds what it finds to the removals it already knows. A
list gathered by listing alone is never enough, because someone who can write to
a folder can hold a listing back with planted names, and can't hold back a
lookup by path. An instance answers a signer's removal at `GET
/v1/people/{person}/removals/{device}`. On the desktop
`IdentityService.removalsFor(signer)` does this with the workspace's identity
folder. The reference code answers `removed` when it is given something that
isn't a list of removals, because that can't show that no removal is known.

A reader shows only values that it took from the body it verified. Two JSON
parsers can read one malformed text differently, for example when a key is
written twice, and this rule keeps what is shown and what was checked the same in
each.

The writer's side runs the same check. `signBlock` checks what it made, with no
removals, and throws when a reader would refuse it, so a seed that doesn't match
its proof or a missing grant is caught before the block leaves the computer.

## Versions

### Of the format

`v` is `1`. A new optional field needs no new version, because readers keep and
verify the fields they don't know. A change that an old reader would misread
raises `v`, and a reader refuses a `v` it doesn't know. An instance or a cache
has to keep a signed block whole, as it received it, because a field it dropped
would break the signature for everyone it serves. An instance keeps every member,
as the canonical form of the whole value it verified.

### Of a block

Two signed blocks with the same `author` and `id` are two versions of one block.
The one with the later `published_at` is the newer. Equal times and equal
fingerprints are one version signed twice, and the later arrival replaces the
signer's proof. Equal times and different fingerprints are a conflict, and the
holder keeps the one it had. An instance applies this rule, and a request to
unpublish takes part in it ([instance-api.md](instance-api.md), What a write goes
through). It replaces a proof only when another computer signed the same version.

## A change's envelope

A change is a run of bytes that one member's app sends to a shared node's room.
Its envelope says whose the bytes are. It is `{ change, sig, signer }`, with no
grant.

| Field of `change` | Type and encoding                                  | Holds                          |
| ----------------- | -------------------------------------------------- | ------------------------------ |
| `v`               | the integer `1`                                    | The format's version.          |
| `room`            | 1 to 80 letters (`A-Z`, `a-z`), digits and hyphens | The room the bytes go to.      |
| `author`          | 64 lowercase hex characters                        | The person whose change it is. |
| `digest`          | 64 lowercase hex characters                        | The SHA-256 of the bytes.      |

The bytes themselves stay outside the signed body, so megabytes of them never go
through the canonical JSON. `sig` is the device's signature under the purpose
`change`, and `signer` is the same proof a block carries. The rules for numbers
and text, for unknown fields and for the canonical form are the block's. This is
the body and the signature of Ana's change to a trip plan's room, signed by her desktop
computer, whose proof is the one in the row above:

```json
{
  "change": {
    "v": 1,
    "room": "trip-plan-0123456789abcdef",
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "digest": "90202925504853497e21fdaad3d18a4caa0d3da1f25796fbfc221181cd5589aa"
  },
  "sig": "175b743f0e8d2e02bb5b8f07ed5e29b1bfaf585785b639bde149f0e78ec4aa96ff1c1ab32431d5c2bc837e60d958ba5be508dba17a21f1ee7316d75852cf5b0d"
}
```

The check takes the envelope, the bytes and the removals. It runs in this order.

1. The value is an object whose `change` is an object with an integer `v`
   (`malformed`).
2. `change.v` is `1` (`unknown-version`).
3. The shape is right and `change` has a canonical form (`malformed`).
4. The signature is checked against its proof as in step 4 of a block's check,
   with the purpose `change` (`bad-statement`, `wrong-device`, `bad-signature`,
   `removed`).
5. The person that signed equals `change.author` (`wrong-author`). A grant plays
   no part.
6. The SHA-256 of the bytes equals `change.digest` (`bad-digest`).

A change that passes answers with its `author` and the `device`. Whether that
person may write to that room isn't asked here. `signChange` runs this check on
what it made and throws when a reader would refuse it.

## The profile card

A person has a name that people read beside their handle. It is free text that
the person can change at any time, and it belongs to the person's key, so it is a
signed document of its own. It travels as `{ profile, sig, signer, grant }`, with
the same proof and the same optional `grant` as a block.

| Field of `profile` | Type and encoding                               | Holds                                                                                                    |
| ------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `v`                | the integer `1`                                 | The format's version.                                                                                    |
| `author`           | 64 lowercase hex characters                     | The key the name belongs to.                                                                             |
| `name`             | optional: a string that follows the rules below | The name. A card with no `name` says that the author shows none, and readers then show the handle alone. |
| `issued_at`        | `2026-12-23T10:15:00Z`                          | When the card was made.                                                                                  |

The rules for numbers and text, for unknown fields, for `null` and for the canonical form
are the block's. This is the body and the signature of Ana's card, signed by her
desktop computer:

```json
{
  "profile": {
    "v": 1,
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "name": "Ana Lima",
    "issued_at": "2026-12-23T10:15:00Z"
  },
  "sig": "aa63bf98c39243886965a80749fd5da671c976ead6030d90fe465fc8bc9742950b02763a971d0d304a05d4bce68ef349f868a21288ffaaf98e2432c518b42505"
}
```

`makeProfile` in the reference code writes the name in Unicode's NFC form and
cuts the time down to the whole second. It leaves `name` out when it is given
none, and it throws on a name that breaks a rule, an empty one included.

### The name's rules

Every reader refuses the same names, and a card with a refused name is
`malformed`. The categories and properties named below are those of Unicode 17.0.
Each example is written as a JSON string, and the last column names the test
vectors that hold the rule.

| Rule                                                                                                                                                                                                                                                     | A refused name                                    | Vectors                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------ |
| It holds 1 to 64 characters, counted as Unicode code points, so it is at most 256 bytes of UTF-8.                                                                                                                                                        | `""`                                              | `name-empty`, `name-too-long`, and `name-longest` (64 emoji), which passes     |
| It is in Unicode's NFC form.                                                                                                                                                                                                                             | `"Jose\u0301"` (an `e` and a combining accent)    | `name-nfd`                                                                     |
| It is well-formed text, with no half of a surrogate pair.                                                                                                                                                                                                | `"Ana \ud800"`                                    | `name-lone-surrogate`                                                          |
| Every code point in it is assigned: none has the category `Cn` in Unicode 17.0.                                                                                                                                                                          | `"Ana \ud83e\ude8b"` (U+1FA8B, new in 18.0)       | `name-unassigned`                                                              |
| It holds no private-use character (`Co`: U+E000 to U+F8FF, U+F0000 to U+FFFFD and U+100000 to U+10FFFD). Each font draws one its own way.                                                                                                                | `"Ana \ue000"`                                    | `name-private-use`                                                             |
| It holds no control character (`Cc`), no format character (`Cf`) and no line or paragraph separator (`Zl`, `Zp`), apart from the joiners and the flag tags below.                                                                                        | `"Ana\u202eLima"` (a direction override)          | `card-direction-override`, `name-line-break`, `name-line-separator`            |
| It holds no character that shows as nothing: none with the property `Default_Ignorable_Code_Point`, and no U+2800 (blank braille), U+16FE4 (Khitan filler) or U+1D159 (musical null notehead), apart from the joiners and the variation selectors below. | `"\u3164\u3164"` (two Hangul fillers)             | `name-blank`, `name-blank-braille`, `name-blank-khitan`, `name-blank-notehead` |
| It has no white space (`White_Space`) at its start or its end.                                                                                                                                                                                           | `" Ana"`                                          | `name-space-at-start`, `name-space-at-end`                                     |
| It never has two white-space characters in a row.                                                                                                                                                                                                        | `"Ana  Lima"`                                     | `name-two-spaces`                                                              |
| It holds no `@`, no small @ (U+FE6B) and no fullwidth @ (U+FF20). A name can then never look like a handle.                                                                                                                                              | `"ana@aleph.example"`, `"ana\uff20aleph.example"` | `card-at`, `name-small-at`, `name-fullwidth-at`                                |

Three kinds of invisible character are needed to write some emoji and some
scripts, so each is allowed in one place and refused everywhere else.

- **The joiners,** U+200C (zero-width non-joiner) and U+200D (zero-width joiner),
  stand only between two characters that are neither white space nor of `Cc`,
  `Cf`, `Zl` or `Zp`. A joiner is `Cf` itself, so two in a row are refused.
  `"Ana\u200d"` is refused (`name-joiner-at-end`), and so is `"Ana \u200dLima"`
  (`name-joiner-beside-space`). A Persian word with a non-joiner and a joined
  emoji pass (`name-joiner-between`).
- **A flag's tags.** The tag characters U+E0020 to U+E007F are `Cf`. They pass
  only in the three sequences that write the flags Unicode recommends for general
  use: U+1F3F4 (black flag), then the tag characters that spell `gbeng`, `gbsct`
  or `gbwls`, then U+E007F (cancel tag). A tag character is its ASCII letter plus
  U+E0000, so `g` is U+E0067. The flags of England, Scotland and Wales pass
  (`name-flag-england`, `name-flag-scotland`, `name-flag-wales`). Any other
  sequence is refused (`name-other-flag`), because most platforms show it as a
  plain black flag, so it would carry text nobody sees. A tag with no black flag
  before it, such as `"Ana\udb40\udc67"`, is refused too (`name-stray-tag`).
- **A variation selector,** U+FE00 to U+FE0F or U+E0100 to U+E01EF, stands only
  directly after a visible character. It is refused at the start of the name,
  after white space, after a joiner, after a flag's cancel tag and after another
  variation selector, so `"\ufe0fAna"` is refused (`name-selector-at-start`), and
  so are two selectors in a row (`name-selector-doubled`). A red heart, which is
  a heart and a selector, passes (`name-emoji-selector`).

#### One Unicode version

A newer version of Unicode assigns more characters, so two readers that asked
their own engines would give different verdicts on a name that holds one. The
rules therefore read one version, 17.0, which the reference code holds as a table
in `packages/shared/src/unicode-17.ts`, written by
`packages/shared/scripts/unicode-table.ts`. It lists the code points of `Cc`,
`Cf`, `Zl`, `Zp`, `Co`, `Cn`, `White_Space` and `Default_Ignorable_Code_Point`. A
second implementation takes these from that table or from the data files of
Unicode 17.0, and never from a later version. A character that 17.0 leaves
unassigned is refused, so nobody can use a newer one in a name until the format
moves to a newer table, which is a change of the format with its own vectors.

NFC is the one thing the reference code still reads from its engine. Unicode's
stability policy keeps the NFC form of text made of assigned characters the same
in every later version, so a reader needs the normalisation data of 17.0 or
later.

### Who may sign a card, and which card wins

Whoever may sign the author's blocks may sign the author's card: a device of the
author's own key, or a device of a person who holds the author's `publish-grant`.
The check runs the six steps of a block's check, with `profile` in the place of
`block` and the purpose `profile`, and it gives the same reasons. A card from a
removed device is `removed`. A card that passes answers with its `author`,
`signer`, `device` and fingerprint, which is the SHA-256 of the canonical JSON of
`profile`. `signProfile` runs the check on what it made and throws when a reader
would refuse it.

Of two valid cards for one author, the one with the later `issued_at` wins. When
two cards share a second and differ, the one whose fingerprint is higher wins,
comparing the hex strings. Every reader then picks the same card without asking
anyone. An instance keeps an author's latest card by this order and serves it
signed.

## The test vectors

`packages/shared/fixtures/signed-block-vectors.json` holds 5 canonical cases, 42
block cases, 9 change cases and 44 profile cases, made from fixed seed texts. A
party's seed is the SHA-256 of its `seed_text`, and `public` is the key of that
seed. Ana (`ana`) has two computers, Bea is a member of a shared node whose key
is `bookshops`, and Cai was never a member. Statements are dated
`2026-12-01T09:00:00Z` and removals `2026-12-20T09:00:00Z`. The file writes every
invisible character, every private-use character, every space other than U+0020 and every combining accent
from U+0300 to U+036F as a `\uXXXX` escape, with a surrogate pair above U+FFFF.

| Member      | What a second implementation does with it                                                                                                                                                                                                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canonical` | For each case, by its `check`: `bytes` compares the canonical form of `input_text` with `expect_hex`. `order` compares the order of the values in that form with `expect_values`. `numbers` reads each `ieee_hex` as a big-endian 64-bit float and compares how it prints with `text`. `refused` expects no canonical form for `input_text`. |
| `signing`   | Compares `signing_hex` with the signing bytes of the named block case.                                                                                                                                                                                                                                                                       |
| `blocks`    | Runs the check on `signed`, or on the parsed `text` where the case holds one, with the case's `removals`, and compares the verdict with `expect`. For a case that passes, compares `author`, `signer`, `canonical_hex` and `fingerprint`.                                                                                                    |
| `changes`   | Runs the change's check on `signed` with the bytes of `update_hex`, and compares the verdict and, for a case that passes, `author`.                                                                                                                                                                                                          |
| `profiles`  | The same as `blocks`, with the card's check. A case with a second card in `other` expects both to pass, and its `author`, `signer`, `canonical_hex` and `fingerprint` describe the card that every reader keeps, in whichever order the two arrive.                                                                                          |

A second implementation checks the signatures in the file. It doesn't have to
produce the same ones.

## Not yet

- **The instance (N3)** is built ([instance-api.md](instance-api.md)). It stores
  each signed block whole, checks it with the removals it knows, applies the rule
  for two versions, refuses a `published_at` far ahead of its clock, keeps each
  author's latest card, takes names and requests to unpublish, and limits the
  size of a block. It does not take a change yet.
- **The relay (phase 4's first slice).** It carries a shared node's changes and
  frames a change's envelope with its bytes.
- **Files (a stage after N4).** The files a block's `content` names are uploaded
  and served by nothing yet.
- **Publishing and unpublishing (N4).** It turns a row of the workspace into a
  body, decides which rows and links go public, and adds the field where a person
  types their name. When a computer is removed, the computer you're on signs again
  the published blocks that match your workspace. A part of a row that readers
  should see, such as its note, task box, tags, icon or cover, joins as an
  optional field, which changes no block already published.
- **Reading other people's blocks (N5).** It settles what a mention of another
  author's block looks like, and what a pinned copy shows when its signer's
  computer was removed afterwards.
- **Shared nodes (phase 4).** The key of a shared node and who holds it, how a
  grant is taken back, the grant that lets a person write to a room, and the
  co-signature that lets a person stand behind a block's fingerprint.
