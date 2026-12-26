# The instance's API

An instance is a server that keeps signed documents and gives each published
node an address. It stores the blocks a person publishes, the request that
unpublishes one, the claim of a name, the request to leave, a person's profile
card and the removals of their computers. It serves each block as JSON and as a
page, and it resolves a name to a key. This document describes what it accepts,
what it answers and in what order it judges a request, so that a second
implementation can be built from this text together with
[signed-block.md](signed-block.md), which holds the block, the card, the
statements and the check of a block, and [identity.md](identity.md), which holds
the keys, the device statements and the removals.

The first implementation is `packages/api`. The routes, the schemas and a typed
client are written once in `packages/shared/src/instance-api`, and the checks of
the three documents are in `packages/identity`. Nothing in Aleph's apps calls an
instance yet.

An instance never signs anything. It has no account, no password, no session and
no cookie, because a signature is the only credential. Anyone may deliver a
signed document, and who carried it makes no difference. The rules under "What a
write goes through" are what make that safe.

Two words have a fixed meaning here. An **author** is the key that blocks are
published under, which is a person's own key or the key of a shared node. A
**person** is a key that vouches for computers. For someone's own blocks the two
are one key.

Every example here is invented and comes from the test vectors, so its keys,
signatures and fingerprints are real. The examples are for an instance whose
domain is `aleph.example`, with its clock at `2026-12-24T12:00:00Z`.

## The routes

There are fifteen JSON routes and two that answer a browser. The public
description of the fifteen is [instance-api.json](instance-api.json), an OpenAPI
3.1 document that the instance also serves at `/v1/openapi.json`. It is made
from the schemas in the code, and a test fails when the committed copy differs.
Some rules can't be said in JSON Schema (a name's rules, that a number is an
integer, that no id is listed twice), so a document that fits the schema can
still be refused. The check described here is the judge.

The instance holds the path and the query of a request to their shapes, and it
hands a signed body to the check unjudged, so one fault gets one refusal. A
member of a path or a query that has the wrong form answers `malformed`, and a
query member the route doesn't know is ignored. A route that takes a body needs
`content-type: application/json`, and the body has to be valid UTF-8.

| Name            | Method and path                                         | What it does                                                                             |
| --------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `health`        | `GET /health`                                           | Answers that the instance is running.                                                    |
| `instance`      | `GET /v1/instance`                                      | Tells the protocol, the domain, who may take a name, the limits and where the source is. |
| `apiDocument`   | `GET /v1/openapi.json`                                  | Serves the OpenAPI document.                                                             |
| `wellKnown`     | `GET /.well-known/aleph.json?name=`                     | Answers the key of one name.                                                             |
| `resolveHandle` | `GET /v1/handles/{name}`                                | Resolves a current or former name, with its claim.                                       |
| `claimHandle`   | `PUT /v1/handles/{name}`                                | Claims a name, or renames an author to it.                                               |
| `readAuthor`    | `GET /v1/authors/{author}`                              | Tells what the instance holds about an author.                                           |
| `listBlocks`    | `GET /v1/authors/{author}/blocks?after=&limit=&device=` | Lists an author's published blocks.                                                      |
| `leave`         | `POST /v1/authors/{author}/release`                     | Removes an author's blocks and releases their names.                                     |
| `writeBlocks`   | `POST /v1/blocks`                                       | Publishes and unpublishes blocks and stores a card.                                      |
| `readBlock`     | `GET /v1/blocks/{author}/{id}`                          | Serves a block as it was signed.                                                         |
| `readTree`      | `GET /v1/blocks/{author}/{id}/tree?limit=`              | Serves a block and the published blocks under it.                                        |
| `readDevices`   | `GET /v1/people/{person}/devices`                       | Lists a person's device statements and removals.                                         |
| `readRemoval`   | `GET /v1/people/{person}/removals/{device}`             | Serves the removal of one computer.                                                      |
| `removeDevice`  | `PUT /v1/people/{person}/removals/{device}`             | Stores a removal.                                                                        |

In the examples below, `<row>` stands for the id of Ana's row "Book the ferry",
`019b4f2a-7c00-7000-8000-000000000001`, and `<ana>` stands for her own
`author`, which is
`0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013`. A document that is shown elsewhere in
this file or in [signed-block.md](signed-block.md) is written as `{ … }`. The
requests run in the order shown, apart from the reads of an unpublished block,
which follow the unpublishing.

### `health`

```
GET /health
200 {"ok":true}
```

### `instance`

```
GET /v1/instance
200 {"protocol":1,"domain":"aleph.example","registration":"listed",
     "limits":{"block_bytes":1048576,"request_bytes":8388608,
               "blocks_per_author":100000,"bytes_per_author":536870912,
               "names_per_author":5,"items_per_write":1000,
               "removals_per_person":100},
     "source":"https://example.org/source"}
```

### `apiDocument`

```
GET /v1/openapi.json
200 {"openapi":"3.1.0","info":{"title":"Aleph instance API","version":"1"}, … }
```

### `claimHandle`

The body is a signed claim. The answer's `result` is `claimed` for an author's
first name, `renamed` for a change of name and `unchanged` for the name they
already go by.

```
PUT /v1/handles/ana
{"claim":{ … },"sig":"0fde70db4858a51325ea67c3d6d57c6c9eef4036188cd669d99a596a0a7af3caec30569264eb7ac79774a99a98f3698093183cba4d967375098ce1e5f8b5350d","signer":{ … }}
200 {"result":"claimed","name":"ana","author":"<ana>"}
```

### `writeBlocks`

The body is `{ publish, unpublish, profile }`, each optional. `publish` is a
list of signed blocks, `unpublish` a list of signed requests to unpublish, and
`profile` one card. The answer has one result for each item, in the request's
order.

```
POST /v1/blocks
{"publish":[{ … },{ … }],"profile":{ … }}
200 {"published":["stored","stored"],"unpublished":[],"profile":"stored"}
```

### `wellKnown`

The route answers 200 for every request. It holds no name in `names` when none
is asked, or when the name is unknown or released, and it never lists every name.
A former name resolves to its author's key.

```
GET /.well-known/aleph.json?name=ana
200 {"names":{"ana":"<ana>"}}
```

### `resolveHandle`

`current` is the author's name today, which differs from `name` when `name` is a
former one. `claim` is the claim of the name asked for. `profile` is the signed
card when the instance holds one that it can serve. A released name answers
`released`, with the release.

```
GET /v1/handles/ana
200 {"name":"ana","domain":"aleph.example","author":"<ana>","current":"ana",
     "claim":{ … },"profile":{ … }}
```

### `readAuthor`

`blocks` counts the addresses the author uses, unpublished ones included. `name`
and `claim` are present while the author goes by a name, `former_names` when
they have had others, and `release` only while they have no current name. An
author the instance never registered answers `not-found`.

```
GET /v1/authors/<ana>
200 {"author":"<ana>","blocks":2,"name":"ana","claim":{ … },"profile":{ … }}
```

### `listBlocks`

The list is in the order of the ids, 100 entries at a time unless `limit` asks
for another number. `limit` is a number from 1 to 9999, and the instance answers
at most 1,000 entries. `more` holds the last id when there are more, and the
next request passes it as `after`. `device` keeps only what that computer
signed. Unpublished addresses are left out, and a withheld block is listed with
`withheld: true`.

```
GET /v1/authors/<ana>/blocks?limit=1
200 {"blocks":[{"id":"<row>",
       "fingerprint":"e6113370c3a6fda6b7cbfb1da1b4afc4e889fc7a68918f91261d615a0d2b9dff",
       "published_at":"2026-12-23T10:15:00Z","signer":"<ana>",
       "device":"a19e243b68c894969618de08a73f0b0eb26cab4b5e8d6de3f3fde13fd2638051"}],
     "more":"<row>"}
```

### `readBlock`

The answer is the stored document, byte for byte, which is the canonical JSON of
the whole signed value as the instance verified it.

```
GET /v1/blocks/<ana>/<row>
200 {"block":{ … },"sig":"c12b9d1f5fbe60629b599725837bbae6a7a934057d8386b14214b435cc4bc5b2fa911fedbd740e53bcf19a9b3b15d23464b2d89ddbcb88e9be73de2d1a18f101","signer":{ … }}
```

### `readTree`

The answer holds the block and the published blocks under it, level by level,
following each block's `children` within the same author. Each block appears
once, so a block that lists itself, or two that list each other, end. A row that
isn't held, is unpublished or is withheld is left out with everything under it.
`limit` is a number from 1 to 9999, 200 when it is absent and at most 1,000.
`truncated` is true when the limit left out a row that would have been served.

```
GET /v1/blocks/<ana>/<row>/tree
200 {"blocks":[{ … }],"truncated":false}
```

### `readDevices`

The answer lists the statements of the computers that have signed something the
instance accepted for the person, and the removals it holds. Both lists are
empty for someone it never saw.

```
GET /v1/people/<ana>/devices
200 {"person":"<ana>","statements":[{ … }],"removals":[{ … }]}
```

### `removeDevice`

The body is a removal, as [identity.md](identity.md) describes it, and the path
names its person and the computer it removes. This removes Ana's laptop.

```
PUT /v1/people/<ana>/removals/25f3a216640686fdbe15fcf28e363bc9289f4689c346b586ac85c2b3504841eb
{"v":1,"purpose":"device-removal","issuer":"<ana>","subject":"25f3a216640686fdbe15fcf28e363bc9289f4689c346b586ac85c2b3504841eb","issued_at":"2026-12-20T09:00:00Z","sig":"e5fd6e83c9bf000ae02127167344fe62e0856f70717cdfd6be327b6715e9d5e420d3e89dda625e0f419bbe4f93a6be3b480c4a6f86cdae0b1cf724083c4c790c"}
200 {"result":"stored"}
```

A removal of a computer that already has one answers `unchanged`, and the first
removal stays.

### `readRemoval`

The answer is the stored removal's bytes, or `not-found`. A reader that checks a
document asks this for the signer named by the statement's `issuer` and the
proof's `device`, as [signed-block.md](signed-block.md) asks of every carrier. A
listing can be held back, and a lookup by key can't.

```
GET /v1/people/<ana>/removals/25f3a216640686fdbe15fcf28e363bc9289f4689c346b586ac85c2b3504841eb
200 {"issued_at":"2026-12-20T09:00:00Z","issuer":"<ana>","purpose":"device-removal",
     "sig":"e5fd6e83c9bf000ae02127167344fe62e0856f70717cdfd6be327b6715e9d5e420d3e89dda625e0f419bbe4f93a6be3b480c4a6f86cdae0b1cf724083c4c790c",
     "subject":"25f3a216640686fdbe15fcf28e363bc9289f4689c346b586ac85c2b3504841eb","v":1}
```

### `leave`

The body is a signed request to leave. `blocks_removed` counts the addresses
that were deleted, unpublished ones included.

```
POST /v1/authors/<ana>/release
{"release":{ … },"sig":"88f9932e6300ca533df46d057752ffb28edaab5e66d04c1dbfe49854357902c8a1190372692e57430c76197e3d94f688ba5599a428f3ae3ed05e55e2906f630f","signer":{ … }}
200 {"result":"released","blocks_removed":2}
```

After it, the author's name answers `released`.

```
GET /v1/handles/ana
410 {"error":{"code":"released","release":{ … },
     "message":"The author has left this instance."}}
```

## The three documents

The instance reads three documents that no other part of the format has. Each is
a body, a signature over the bytes of the signing rule, and a `signer`, which is
the same proof a block carries. The fingerprint of each is the SHA-256 of the
canonical JSON of its body. The encodings are the block's: `v` is the integer
`1`, a key is 64 lowercase hex characters and a time is such as
`2026-12-23T10:15:00Z`. The rules of [signed-block.md](signed-block.md) about
numbers, text and `__proto__` apply to the whole value. A member of the body
that a reader doesn't know is kept, and the signature covers it.

| Document             | Purpose          | Body                                                      | Who may sign                          |
| -------------------- | ---------------- | --------------------------------------------------------- | ------------------------------------- |
| Request to unpublish | `unpublish`      | `tombstone`: `{ v, id, author, unpublished_at }`          | Whoever may sign the author's blocks. |
| Claim of a name      | `handle`         | `claim`: `{ v, name, domain, author, claimed_at }`        | Whoever may sign the author's blocks. |
| Request to leave     | `handle-release` | `release`: `{ v, domain, author, released_at, moved_to }` | A computer of the author's own key.   |

`id` follows the rule of a block's `id`. A `name` is 3 to 32 characters from
`a-z`, `0-9` and `-`, with a letter or digit first and last and no two hyphens in
a row. A `domain` is a host as a URL holds it, in lower case, with its port when
the port isn't the scheme's own, such as `aleph.example` or `localhost:3001`.
`moved_to` is optional and is a domain. A tombstone and a claim may carry a
`grant` beside them, as a block does. A release carries none that anybody reads.

The check of each is the check of a block with its own body and purpose. It
answers `malformed` when the value isn't an object whose body is an object with
an integer `v`, then `unknown-version` when `v` isn't 1, then `malformed` when
the shape is wrong or the body has no canonical form. Then, for a tombstone and
a claim, it applies `checkActsFor` of a block's check, which answers
`bad-statement`, `wrong-device`, `bad-signature`, `removed`, `no-grant` or
`bad-grant`. A request to leave takes a narrower rule. It answers the first four
of those for the same reasons, and `wrong-author` when the signer's person isn't
`release.author`, so a member who holds a grant can't take a shared node off the
instance.

### Request to unpublish

Ana's desktop unpublishes her row. The request says that from
`unpublished_at` on, the address holds nothing.

```json
{
  "tombstone": {
    "v": 1,
    "id": "019b4f2a-7c00-7000-8000-000000000001",
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "unpublished_at": "2026-12-23T11:00:00Z"
  },
  "sig": "9fdd6b4aa0cd0c56e41f4a4e9cabd244e2f88cd17e31a65169521a83b9db37f9763014e2f8f43569e8a88f566248e9c1a8490ba2b8aa5506c684ffeb10f5550b",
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

The signature covers these bytes, in UTF-8, with no newline after the last:

```
aleph-sig-v1
unpublish
{"author":"0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013","id":"019b4f2a-7c00-7000-8000-000000000001","unpublished_at":"2026-12-23T11:00:00Z","v":1}
```

The fingerprint is `723e53c0638b4e8763d3f62efdc8421fb9e881c107cbad202bbe7ac4429eedeb`.

### Claim of a name

Ana's desktop claims `ana` on `aleph.example`. The domain is inside the signed
body, which stops a claim made for one instance from being used on another.

```json
{
  "claim": {
    "v": 1,
    "name": "ana",
    "domain": "aleph.example",
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "claimed_at": "2026-12-23T10:00:00Z"
  },
  "sig": "0fde70db4858a51325ea67c3d6d57c6c9eef4036188cd669d99a596a0a7af3caec30569264eb7ac79774a99a98f3698093183cba4d967375098ce1e5f8b5350d",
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

The signature covers these bytes, in UTF-8, with no newline after the last:

```
aleph-sig-v1
handle
{"author":"0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013","claimed_at":"2026-12-23T10:00:00Z","domain":"aleph.example","name":"ana","v":1}
```

The fingerprint is `56e0cd4b633bca05cbe24d36fdad681283e501e51adea8d8a8f1bd85bf184cb3`.

### Request to leave

Ana leaves `aleph.example` and says she went to `other.example`.

```json
{
  "release": {
    "v": 1,
    "domain": "aleph.example",
    "author": "0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013",
    "released_at": "2026-12-24T09:00:00Z",
    "moved_to": "other.example"
  },
  "sig": "88f9932e6300ca533df46d057752ffb28edaab5e66d04c1dbfe49854357902c8a1190372692e57430c76197e3d94f688ba5599a428f3ae3ed05e55e2906f630f",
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

The signature covers these bytes, in UTF-8, with no newline after the last:

```
aleph-sig-v1
handle-release
{"author":"0ae8ccf2384f5b3192c27f0cb4a6e8119aee0fd2ceb8557d6b5240c0f8ac9013","domain":"aleph.example","moved_to":"other.example","released_at":"2026-12-24T09:00:00Z","v":1}
```

The fingerprint is `d82d39ed451810a9e98e55bcde404e9dce45de9661eeda90fff8c95bc8e3e05e`.

## What a write goes through

`POST /v1/blocks` works in two phases. The first judges every item and touches no
row. The second is one transaction, so a request is stored whole or not at all.

The request is `malformed` unless its body is an object, `publish` and
`unpublish` are lists where they are given, it holds 1 to 1,000 items in all
(the card counts as one), and no address (`author` with `id`) appears twice.

The items are then judged in order: the blocks, the requests to unpublish and
the card. The first failure ends the request, and the error names the item.

1. The document's check, with the removals the instance holds for the person its
   statement names. A refusal keeps its own name.
2. The whole signed value has a canonical form (`malformed`), and its bytes are
   at most `block_bytes` long (`too-large`).
3. Its time (`published_at`, `unpublished_at` or `issued_at`) is at most five
   minutes ahead of the instance's clock (`ahead-of-clock`).
4. Its author goes by a name on this instance (`not-registered`).

The instance then applies the items inside one transaction. A removal or a
release can arrive while the first phase runs, so the transaction first asks
again whether each signer's computer is removed (`removed`) and whether each
author still has a name (`not-registered`). Each item then meets what is held.
An author who left has a **floor**, the `released_at` of their release, and
anything signed at or before it is `stale`, the card included.

| What arrives              | What is held at the address                                                | Result                                          |
| ------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------- |
| A block signed at `t`     | nothing                                                                    | `stored`                                        |
|                           | a block signed earlier                                                     | `stored`, in its place                          |
|                           | a block of time `t` with the same fingerprint, signed by the same computer | `unchanged`                                     |
|                           | a block of time `t` with the same fingerprint, signed by another computer  | `resigned`, and the stored document is replaced |
|                           | a block of time `t` with another fingerprint                               | `conflict`                                      |
|                           | a block signed later                                                       | `stale`                                         |
|                           | a tombstone signed before `t`                                              | `stored`, in its place                          |
|                           | a tombstone signed at `t` or later                                         | `stale`                                         |
| A tombstone signed at `u` | nothing                                                                    | `unpublished`                                   |
|                           | a block signed at `u` or earlier                                           | `unpublished`, in its place                     |
|                           | a block signed later                                                       | `stale`                                         |
|                           | a tombstone signed earlier                                                 | `unpublished`, in its place                     |
|                           | a tombstone signed at `u`                                                  | `unchanged`                                     |
|                           | a tombstone signed later                                                   | `stale`                                         |

A tie between a block and a tombstone goes to the tombstone, because
unpublishing is the safer reading of two documents signed in the same second.
"The same computer" means the same person and the same device. The same computer
makes the same signature, so whatever else differs from the stored copy is
unsigned, and the stored copy stays.

A card meets the stored card. With none stored it is `stored`. A card with the
same fingerprint is `unchanged` or, when another computer signed it, `resigned`.
Otherwise the card with the later `issued_at` wins, and between two of the same
second the one with the higher fingerprint, so the arriving card is `stored` or
`stale`.

Each accepted document's device statement is kept when it is the first the
instance sees of that computer. After the items the instance counts what each
author and each signer now holds, and a count over its limit answers
`over-quota`, which undoes the whole request.

These rules make delivery by anyone safe. An old copy of a block is `stale`
against the newer version, against the tombstone or against the floor that a
leaving author left behind.

## Names

`PUT /v1/handles/{name}` takes a claim. It is judged in this order: the check of
the claim; the document's size (`malformed`, `too-large`); `claim.name` equals
the path's name (`address-mismatch`); `claim.domain` equals the instance's domain
(`wrong-domain`); `claimed_at` is at most five minutes ahead of the clock
(`ahead-of-clock`). Then, in one transaction:

1. The name is on the instance's reserved list: `name-reserved`.
2. Another key holds or held the name: `name-taken`.
3. The author has never been registered. Under `listed` registration their key
   must be one the operator listed, or the answer is `registration-closed`. Under
   `open`, any key may claim. A registered author stays registered.
4. The author has left before: `claimed_at` must be later than their release's
   `released_at` (`stale`).
5. The name is the one the author goes by: the answer is `unchanged`, and a claim
   with a later `claimed_at` replaces the stored one.
6. Otherwise, when the author has a current name, `claimed_at` must be later than
   that claim's (`stale`). A new name when the author already holds
   `names_per_author` names, former and released ones counted, answers
   `too-many-names`. The current name becomes former and this one current. The
   result is `renamed`, or `claimed` when the author had no current name.

A claim that takes its author over the byte limit answers `over-quota` and
stores nothing. An accepted claim's device statement is kept, as for any accepted
document, so a member who claimed a shared node's name is then a person whose
removals the instance accepts.

A name that a key once held on an instance never passes to another key, so an
old mention of `@ana@aleph.example` can't come to point at a stranger. A former
name keeps resolving to its key, and its pages redirect to the current one. A
name gives the display address `@ana@aleph.example/<id>`, the page
`https://aleph.example/@ana/<id>`, and the right to publish under that key on
this instance.

### Leaving

`POST /v1/authors/{author}/release` takes a request to leave. It is judged in
this order: the check of the release; the document's size; `release.author`
equals the path's (`address-mismatch`); the domain (`wrong-domain`); the clock
(`ahead-of-clock`). Then, in one transaction:

- An author with no current name answers `unchanged` when the stored release has
  the same `release` member as this one, whichever of their computers signed it,
  and the stored copy stays. Otherwise the answer is `not-found`.
- `released_at` must be later than the current claim's `claimed_at` (`stale`).
- Every block and tombstone of the author is deleted, and so is their card. Their
  names become released, the release is stored, and its `released_at` becomes the
  floor. Removals are kept.

The author's addresses then answer `released` with the release, and nothing
signed at or before that time is accepted again. Leaving is never refused for
quota.

A name can move in two ways here. A new claim moves it to another name on the
same instance, and the old name stays the author's. To move to another instance,
the author claims a name there, publishes their blocks there and sends this
instance a release with `moved_to`. A reader who follows an old address then gets
`released` with the new domain. Moving a name to another key isn't built.

## Removals and withheld blocks

A removal is accepted when it has a statement's shape (`malformed`), its
signature verifies and its purpose is `device-removal` (`bad-statement`), it is
no larger than `block_bytes` (`too-large`), its `issuer` and `subject` equal the
path's person and device (`address-mismatch`), its `issued_at` is at most five
minutes ahead of the clock (`ahead-of-clock`), and the instance knows the person,
as an author or through a device statement (`not-registered`). The last rule
stops a stranger from filling the table. A removal is permanent, so no route
takes one back.

From then on the instance refuses anything new that computer signs. A block it
already holds under that computer's signature is **withheld**: `readBlock`
answers `withheld` with the removal, the tree leaves it out, the list marks it,
and its page says it can't be shown at the moment. The same body signed again by another of the person's
computers arrives as `resigned` and is served again. Whether a block is withheld
is worked out at each read, so a removal rewrites no block. A card is withheld by
the same rule, and an answer that would hold it leaves it out until a later card,
or the same card signed again, arrives.

A claim of a name and a request to unpublish stay in force when their computer
is removed later, because undoing either by itself would surprise the author. The
author renames with a later claim, or publishes the block again with a later
time.

## Errors

Every answer that isn't a success is `{ "error": { "code", "message" } }`. The
message is one English sentence for a developer. An app shows its own words,
chosen by the code. `item` is present when a write of several documents fails on
one of them, and names the list and the place in it
(`{ "list": "publish", "index": 0 }`), or `{ "list": "profile" }` for the card.
`withheld` comes with `removal`, `unpublished` with `tombstone` and `released`
with `release`, so a reader can verify why.

| Status | Code                     | Message                                                                                    |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------ |
| 400    | `malformed`              | The request or a document in it doesn't have the documented shape.                         |
| 400    | `unknown-version`        | The document's version is one this instance doesn't know.                                  |
| 400    | `address-mismatch`       | The document names another address than the URL.                                           |
| 400    | `wrong-domain`           | The document was made for another instance.                                                |
| 403    | `bad-statement`          | The device's statement doesn't verify.                                                     |
| 403    | `wrong-device`           | The statement vouches for another device.                                                  |
| 403    | `bad-signature`          | The signature doesn't verify.                                                              |
| 403    | `removed`                | The device that signed this was removed by its person.                                     |
| 403    | `no-grant`               | The signer isn't the author and carries no grant.                                          |
| 403    | `bad-grant`              | The grant doesn't let this signer publish for this author.                                 |
| 403    | `wrong-author`           | Only a device of the author's own key may sign this.                                       |
| 403    | `not-registered`         | The author or person has no name on this instance.                                         |
| 403    | `registration-closed`    | This instance gives names only to keys its operator listed.                                |
| 403    | `over-quota`             | A limit this instance sets for the author is reached: addresses, bytes, names or removals. |
| 403    | `name-reserved`          | This name is reserved on this instance.                                                    |
| 403    | `too-many-names`         | The author already holds the most names an author may hold here.                           |
| 404    | `not-found`              | Nothing is at this address.                                                                |
| 405    | `method-not-allowed`     | This address doesn't answer this method.                                                   |
| 409    | `stale`                  | The instance holds something signed later, or at the same time, at this address.           |
| 409    | `conflict`               | The instance holds another version signed at the same second.                              |
| 409    | `name-taken`             | The name belongs to another key.                                                           |
| 409    | `withheld`               | The block is held and can't be served, because the device that signed it was removed.      |
| 410    | `unpublished`            | The block was unpublished.                                                                 |
| 410    | `released`               | The author has left this instance.                                                         |
| 413    | `too-large`              | The request or a document in it is over this instance's limit.                             |
| 415    | `unsupported-media-type` | The body must be JSON, sent as application/json.                                           |
| 422    | `ahead-of-clock`         | The document's time is more than five minutes ahead of this instance's clock.              |
| 500    | `internal`               | The instance failed. The fault is on its side.                                             |
| 503    | `unavailable`            | The instance can't answer at the moment.                                                   |

Every route can also answer `malformed`, `not-found`, `method-not-allowed`,
`unsupported-media-type`, `too-large`, `internal` and `unavailable`. The OpenAPI
document lists each route's other codes under its statuses. `unavailable` means
that the database was busy, and asking again later can work. An address that
exists answers `method-not-allowed` for another method, with an `allow` header.

## Limits

The instance's operator sets the limits, and `/v1/instance` tells them. The
variable names and their defaults are in
[SELF-HOSTING.md](../../packages/api/SELF-HOSTING.md). Rate limits are the job of
the proxy in front of the instance.

| Limit                 | Default     | What it counts                                                                                                                                       | Past it          |
| --------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `block_bytes`         | 1,048,576   | The canonical bytes of one document: a block, a tombstone, a card, a claim, a release or a removal.                                                  | `too-large`      |
| `request_bytes`       | 8,388,608   | The bytes of a request's body.                                                                                                                       | `too-large`      |
| `items_per_write`     | 1,000       | The documents in one write. It can't be set above 1,000.                                                                                             | `malformed`      |
| `blocks_per_author`   | 100,000     | The addresses one author uses, unpublished ones included.                                                                                            | `over-quota`     |
| `bytes_per_author`    | 536,870,912 | The bytes of everything stored for one key: blocks, tombstones, the card, the claims, the release and the device statements noted for it.            | `over-quota`     |
| `names_per_author`    | 5           | The names one author holds, former and released ones included.                                                                                       | `too-many-names` |
| `removals_per_person` | 100         | The removals one person holds. Removals don't count toward `bytes_per_author`, so a full quota never stops someone from reporting a stolen computer. | `over-quota`     |

A member of a shared node is charged for the statement of their own computer.

A count over its limit refuses only a change that raises it. A write is judged on
the counts it would leave, and it is accepted when no count it leaves is both
over its limit and higher than before. Taking things away is never refused for
quota: a request to leave, and a tombstone that replaces a block the author
holds, each with the statement of the computer that signed it. So an author above
a limit that the operator lowered can always unpublish and leave.

## The page

`GET /@{name}/{id}` answers HTML, and `GET /assets/page.css` answers its one
stylesheet. `HEAD` answers the same headers, and a `POST` or a `PUT` to either
answers 404.
The page shows the block and up to 500 nodes of its tree, with its properties,
and a line such as "Published by Ana Lima (@ana@aleph.example) on 23 December
2026." The name comes from the card when the instance holds one it can serve, and
the handle is always shown, because a page is where a stranger arrives. The page
runs no script and loads nothing but its stylesheet. Its `link` header and a
`<link rel="alternate">` name the block's JSON.

| State                                     | Status | What the page says                                                                    |
| ----------------------------------------- | ------ | ------------------------------------------------------------------------------------- |
| Found                                     | 200    | The node, its rows, who published it and "This node as JSON".                         |
| A former name                             | 301    | It redirects to the same id under the current name.                                   |
| Unpublished                               | 410    | When it was unpublished.                                                              |
| Withheld                                  | 409    | That the node can't be shown until its author publishes it again.                     |
| No such node, or a name in the wrong form | 404    | That there is no published node at the address.                                       |
| No such name                              | 404    | That nobody on the domain goes by that name.                                          |
| The author left                           | 410    | That the name is no longer on the domain, and where they moved when the release says. |

Every state but the first asks search engines to leave the page out. A successful
page may be cached and has to be checked again each time, and no other answer is
kept. Every answer carries `access-control-allow-origin: *`, so a page on another
site can read it, and an `OPTIONS` request answers 204. A page whose tree was cut
at 500 nodes says "This page shows the first 500 nodes." in its footer.

Every piece of text a stranger wrote is escaped. A web link becomes a link only
when its scheme is `http` or `https`, and any other shows as written. A link to a
block of the same author that is published here goes to that block's page, and
any other link to a block shows its label as text.

## The vectors

`packages/shared/fixtures/instance-vectors.json` holds 26 cases of the three
documents, 9 tombstones, 11 claims and 6 releases, made with the parties of
`signed-block-vectors.json`. Every claim is made for `aleph.example` at
`2026-12-23T10:00:00Z`, every request to unpublish is signed at
`2026-12-23T11:00:00Z` and every release at `2026-12-24T09:00:00Z`. Each case
holds `name`, `says`, `signed`, `removals` and `expect`. A case that passes also
holds `author`, `signer`, `fingerprint`, `canonical_hex`, which is the body's
canonical JSON, and `signing_hex`, which is the exact bytes its signature covers.
The cases hold every reason of the three checks.

A second implementation runs each case's check with its `removals`, compares the
verdict with `expect`, and for a case that passes compares `author`, `signer`,
`fingerprint`, `canonical_hex` and `signing_hex`. It checks the signatures in the
file, and it doesn't have to make the same ones. The 42 block cases and the 44
card cases of `signed-block-vectors.json` hold the other two documents, and
[signed-block.md](signed-block.md) says how to use them. The routes are
described by [instance-api.json](instance-api.json), and the reference tests send
all the cases to them.

## The engine

A card's name rules read Unicode 17.0, and NFC is the one thing they read from
the engine that runs them ([signed-block.md](signed-block.md), One Unicode
version). The instance therefore refuses to start on an engine whose Unicode is
older than 17.0, or on a Node older than 24.

## Not yet

- **Publishing from the app (N4).** Nothing calls the instance yet. The first
  time a person publishes, the app has to claim their name, and under `listed`
  registration the operator needs their key first. N4 also designs how the page
  looks, decides whether a node can be published without appearing in its
  author's public list, and adds the tools an operator needs before strangers use
  an instance, such as taking a block down.
- **Reading other people's blocks (N5).** A name resolves through
  `/.well-known/aleph.json`, and a reader verifies what it reads with the block's
  check and the signer's removal. N5 decides whether to follow a release's
  `moved_to`, how a domain that serves a static well-known file names its
  instance, and what is cached.
- **Shared nodes (phase 4).** The relay that carries a room's changes, the
  framing of a change's envelope, the grant that lets a person write to a room,
  how a grant is taken back, and who may take a shared node off an instance.
- **Files and images,** in a stage of their own after N4: how a block names one,
  the signed upload, where the bytes live and how they are served safely.
- **Phase 5.** A name that moves to another key, an operator's override, the
  exchange between instances and how long a request to unpublish has to be kept.
