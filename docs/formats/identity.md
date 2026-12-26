# Identity

How a person's identity is made, how it is written down, and what a signature
covers: the contract for N1 (`docs/plans/n1-identity.md`), written so that
another client, such as the phone app or an Emacs package, can read and write
the same documents from this text alone. The desktop is the first implementation
(`packages/identity`). The types are in `packages/shared/src/types/identity.ts`.

## The model

A person has one **person key**, an ed25519 key pair. Each computer has its own
**device key**, also ed25519. The person key signs a **statement** that names a
device key, and that statement is how others learn that the computer belongs to
the person. A removal is a second kind of statement, and it is permanent for the
device key it names. A removed computer that comes back makes a new key. A holder
statement is the third kind: it says that the device it names holds the person
key, because the identity was made on it or its recovery sheet was typed into it.
A removal of the device ends what its holder statement says.

Approvals, removals and holder statements are three sets that only grow. Any two
copies of the data merge by taking the union of each set, with no ordering rule.
The number of computers that hold the person key is the count of holder
statements whose device has no removal, and every computer of the person counts
the same once it has read the folder.

## Encodings

- A key and a signature are written in lowercase hexadecimal. A public key is 64
  characters and a signature is 128.
- Field names in every document are in snake_case.
- A time is ISO 8601 in UTC with whole seconds, for example `2026-12-23T10:15:00Z`.
- Every document has `v`, an integer, which is `1` today. A reader that meets a
  `v` it does not know ignores the document.

## The recovery sheet

The sheet is the person key's 32-byte seed written as 24 words of the BIP-39
English list. The words encode the seed itself. The second half of BIP-39, which
stretches a phrase into a 64-byte seed, is not used.

To write the words, append the first byte of the SHA-256 hash of the seed to the
seed. That gives 264 bits. Cut them into 24 groups of 11 bits, most significant
bit first, and read each group as an index into the list of 2048 words. To read a
sheet, do the same in reverse and compare the last byte with the hash of the
seed. A sheet whose check byte differs is refused.

For example, a seed of 32 zero bytes is the sheet `abandon` 23 times followed by
`art`.

A reader of typed text splits it on white space, commas and list numbers
(`3.` or `3)`), ignores letter case, and accepts a word whole or by its first
four or more letters when they match one word of the list alone.

## What a signature covers

A signature is made over these bytes, in UTF-8:

```
aleph-sig-v1
<purpose>
<canonical JSON of the body>
```

The three lines are joined by a newline character, with no newline after the
last. The purpose line stops a signature made for one kind of document from
passing as another. A purpose is a string of one line: a writer refuses any
other value, and a reader refuses a signature whose purpose is anything else,
such as a list or an object that would print as a purpose. The body is every field of the document except `sig`
(and except `proof` for the request's own proof, as the table lists), so a later version can add a field
with no new signing rule.

| Purpose                | Made with                          | Body                                       |
| ---------------------- | ---------------------------------- | ------------------------------------------ |
| `device`               | the person's key                   | the statement without `sig`                |
| `device-removal`       | the person's key                   | the statement without `sig`                |
| `device-holder`        | the person's key                   | the statement without `sig`                |
| `publish-grant`        | the key blocks are published under | the statement without `sig`                |
| `device-request`       | the device's key                   | the request without `sig`                  |
| `device-request-proof` | HMAC-SHA256 with the code key      | the request without `proof` and `sig`      |
| `device-approval-seal` | HMAC-SHA256 with the code key      | the whole device statement, `sig` included |

**Canonical JSON** follows RFC 8785. Keys are sorted by UTF-16 code unit. Numbers
are printed as ECMAScript prints them. Strings are escaped as `JSON.stringify`
escapes them. A writer refuses a number that is not finite, an `undefined`, a
list with a hole, a function, a symbol, a bigint, an object that is not plain, and
a string with a lone surrogate.

**Keys.** An ed25519 private key is made from its 32-byte seed. In Node, that is
`crypto.createPrivateKey` over the PKCS8 DER prefix `302e020100300506032b657004220420`
followed by the seed. The public key is the last 32 bytes of the SPKI export,
whose prefix is `302a300506032b6570032100`. Signing is `crypto.sign(null, bytes, key)`
and checking is `crypto.verify(null, bytes, key, signature)`.

**The code key** is made from the four secret words a new computer shows after
its request's word. It is PBKDF2-HMAC-SHA256 over the four words in lower case joined by single spaces,
with the salt `aleph-approval-v1`, a newline, and the device's public key in
hexadecimal, at 600,000 rounds, 32 bytes long. Every HMAC is compared in constant
time. The code key is used for the request's `proof` and the record's `seal`, and
for nothing else.

## The documents

**A statement** is `{ v, purpose, issuer, subject, issued_at, sig }`. `purpose` is
`device` for an approval, `device-removal` for a removal and `device-holder` for
a holder statement. `issuer` is the
person's public key, `subject` is the device's public key, and `sig` is the
issuer's signature. A statement has no device name and no expiry. It travels
inside signed documents, so a name would become public, and an expiry would stop
a person's old signatures from verifying. A publishing grant has the same six
fields, with another meaning for `issuer` and `subject`, which
[signed-block.md](signed-block.md) gives.

Example, for the invented person Ana and her second computer:

```json
{
  "v": 1,
  "purpose": "device",
  "issuer": "<64 hex characters, Ana's public key>",
  "subject": "<64 hex characters, the new computer's public key>",
  "issued_at": "2026-12-23T10:15:00Z",
  "sig": "<128 hex characters>"
}
```

**A request** is what a new computer writes to ask for approval:
`{ v, device, name, platform, requested_at, proof, sig }`. `name` has at most 64
characters. `platform` is `mac`, `windows` or `linux`. `proof` is the HMAC of the
request, 64 hex characters. `sig` is made with the device's own key.

**A record** is what an approving computer writes back:
`{ v, statement, name, platform, seal }`. `statement` is a `device` statement.
`seal` is the HMAC of that statement under the code key, or `null` for the first
device of an identity, which no request made. The `name` and `platform` are
unsigned and for display only.

## Checking a signature made by a device

A signer attaches `{ device, statement }` to what it signed. To check, in this
order:

1. The statement's own signature verifies under its `issuer`, and its purpose is
   `device`. Otherwise the answer is `bad-statement`.
2. `statement.subject` equals `device`. Otherwise `wrong-device`.
3. The purpose is not one of the seven in the table above, and the signature
   verifies under the device key. Otherwise `bad-signature`.
4. No removal that names this issuer and this device, and whose own signature
   verifies, is known. Otherwise `removed`.

A removal whose signature fails is ignored, because anyone can write a file. The
test never compares dates: a stolen computer can backdate what it signs, so a date
test would protect nothing.

The seven purposes in the table belong to the format's own documents, and each of
those documents has its own rule for who signs it. A device never signs anything
else under one of them, so a reader refuses a device's signature under any of the
seven, even when the signature itself verifies. The documents that a device signs
under other purposes, such as a published block, are in
[signed-block.md](signed-block.md).

When all four hold, the signature belongs to the person named by `issuer`.

## In the synced folder

Under the workspace's `.aleph/identity/`, a folder that syncs with the rest of
the workspace:

```
.aleph/identity/
  requests/<word>.json
  approvals/<device>.json
  <person>/devices/<device>.json
  <person>/removals/<device>.json
  <person>/holders/<device>.json
```

- `requests/<word>.json` holds a request. `<word>` is the request's word: the
  word of the recovery sheet's list at the index that the first 11 bits of the
  SHA-256 of the device's public key give. The new computer shows it before its
  four secret words, and its person types all five on the computer that
  approves. The request's author deletes the file once the request is approved,
  cancelled or expired, and while the request is alive it writes the request
  back over anything else at that path. No other computer deletes it.
- `approvals/<device>.json` holds the record that approves `<device>`: a copy of
  the one under the person's folder, at a path the new computer can work out
  before it knows who the person is. The computers of the person write it for
  45 minutes after the approval, while the request stands in the folder. The
  computer it is addressed to deletes it once it has taken the approval or given
  up, and a computer of the person deletes it once the 45 minutes have passed.
- `<person>/devices/<device>.json` holds a record.
- `<person>/removals/<device>.json` holds a removal statement.
- `<person>/holders/<device>.json` holds a holder statement. A computer writes its
  own when the identity is made on it, when it is recovered on it, when the
  sheet is typed into an approved computer so that it holds the key too, and
  when a removed computer that holds the key makes itself a new device key.

`<device>` and `<person>` are public keys in hex, and `<word>` is one of the
list's 2,048 words. The folder holds public material alone: no seed, no secret
word and no passphrase is ever written there. A request's word is worked out
from a public key, so it tells a reader nothing the request doesn't.

A file is written once, and a file that holds a valid document is never
rewritten, so two computers never contend for one and a sync service has nothing
to merge. A file that fails the reader's check holds no document: a writer with a
valid document for that path writes over it, so a file planted at a path cannot
keep a document out. Nothing is written over a file that a sync service keeps
online only. A reader ignores a file whose name disagrees with its content, whose
signature fails, or that is larger than 4,096 bytes (a record is about 600).

### How a file is read and written

Anyone who can write to the folder can put a link, a pipe or a very large file
where a document belongs, so a reader trusts nothing about a file before it has
the file open:

- It takes the stat of the name itself, so a link is seen as a link, and it opens
  nothing but a plain file of at most 4,096 bytes.
- It opens the file without following a link and without waiting (`O_NOFOLLOW`
  and `O_NONBLOCK`, where the system has them), takes the stat again from the open
  file, and reads at most 4,097 bytes.
- A file that a sync service keeps online only is never opened. The reader asks
  the service for it, at most once a minute, and reads the path as holding nothing
  until the file is back.

A writer never leaves the folder:

- It makes each folder of a path one level at a time, and stops when a level is a
  link or a file.
- It checks that the folder it is about to write in is, by its real path, the one
  under the workspace's `.aleph/identity/`.
- It creates a file in the mode that fails when anything stands at the name, a
  link included. To write over a file that holds no document, it creates a staged
  file with a random name in the same mode and renames it into place.

### What a reader finds, and how soon

Anyone who can write to the folder can fill it with names. So a document that a
reader needs by a deadline sits at a path the reader can work out, and is read by
that path, whatever else the folder holds:

- A computer that waits for its approval reads `approvals/<its own key>.json`.
- A computer that approves reads `requests/<word>.json`, from the first of the
  five words its person types. It lists no requests, and shows nothing of a
  request before the words prove it.
- A computer of the person reads the removal and the holder statement of each
  device it knows of, at their paths. The devices it knows of are the person's
  own, since only the person key signs a record.
- A check of a signature reads the signer's removal at
  `<issuer>/removals/<device>.json`, beside the removals the computer already
  knows.

These lookups are never refused for a pass's allowance, because what a computer
can name is bounded by the person's own devices.

A document that no reader can name beforehand is found by a listing: a computer
the person approved elsewhere, under `<person>/devices/`, and a removal of a
computer this one never heard of, under `<person>/removals/`. One pass of a
listing examines at most 4,096 names, reads at most 64 files it holds no verdict
for, and asks a sync service about at most 8. The listing then keeps its place,
and the next pass goes on from there, never past a name it could not examine.
One cycle through a folder takes its names divided by 4,096, plus its unread
files divided by 64, in passes, counted from the moment the names stop changing.
Someone who keeps writing names can hold a listing back for as long as they keep
writing, and someone who deletes a file keeps it from every reader. Nothing with
a deadline rests on a listing, and a check of a signature never does.

The desktop keeps each file's verdict, the document it held or none, with the
file's stat (its inode, size and time), and reads a file again only once its stat
changes. An unchanged folder then costs one stat per file.

On a computer with no identity, the page says which computer made the
workspace's identity only when one person alone has a record there that stands
and the folder was read whole. Those listings start again at each pass and keep
no place, because nothing waits on them. A record is signed by its own person, so
anyone can plant one under a key of their own and backdate it: when two compete,
or when the folder is too full to read whole in one pass, the page says that the
workspace has an identity and names no computer.

### The life of a request

A new computer shows five words. The first is its request's word, which is
public and names the request's file. The other four are the secret that the
request's `proof` and the record's `seal` are made from, as above. The new
computer picks a device key whose word no live request in the folder uses,
trying up to 8 keys.

A request is alive for 30 minutes after `requested_at`, with 5 minutes of
allowance for clocks that disagree. An approver allows 5 wrong codes for one
request, after which the request is dead and the new computer asks again with new
words. While its request is alive, the new computer writes it again at each tick,
over anything else at its path, so a write that failed, a file deleted since, or a
file planted there gives way to the request.

Someone who can write to the folder can plant a request of their own at another's
path. The typed words then fail against it, which costs one of the planted
request's tries and none of the real one's, and the real request is back at the
new computer's next tick. Someone who plants it again at every tick keeps the
approval from happening, as someone who deletes the request at every tick does.

The new computer judges its approval's time by its own clock. A record's
`issued_at` is chosen by whoever signed it, so it bounds nothing on its own. The
new computer takes an approval until 45 minutes after it asked: the request's 30
minutes, the 5 minutes of allowance, and 10 more for a sync service that brings
an approval late. Then it stops, deletes its request, its approval's file and the
device key it asked with, forgets the words and their code key, and its page says
that the request ran out. An approval that arrives after that vouches for a key no
computer holds, and its record stays in the person's list until the person
removes it. Someone who works out the four words from the request's `proof` has
those 45 minutes to plant a record, and no longer.

## On each computer

A computer keeps its own state in its app data, never in the synced folder: the
device key and, on a computer that holds it, the person key, each sealed by the
operating system's key store or by a passphrase the person typed; the public
statement that approves this computer; and the union of the records, removals and
holder statements it has seen. A person key made or typed on one computer stays
there. Another computer gets a statement from an approval and never the key,
unless its person types the recovery sheet into it.

A computer counts as holding the person key when its app data holds the sealed key
and the holder statements it knows include one for its own device. Before each use
it checks that the key it opened makes the person its state names, and it signs
nothing when the two differ. A sealed key left by a set-up that never finished is
therefore never used.

A removal can't take the person key back from a computer that holds it. It makes
what that computer signs with its device key refused, and no more. A removed
computer that still holds the key can do two things, each at its person's word. It
can vouch for a new device key of its own with the key it holds, which makes it one
of the person's computers again. It can delete its copy of the person key, after
which it is a removed computer like any other and asks for approval again. Asking
for approval never deletes a key.

When the recovery sheet brings an identity back to a computer whose keys can't
be read (a reset key store, a damaged sealed file, or another computer's data
copied over), the computer keeps the records, removals and holder statements its
data knew of that identity, and remembers the device key its data held in
`state.json`'s `earlier` list. A state with no `earlier` field has none. Aleph
can't tell this computer's own earlier key from the key of the computer its data
was copied from, which may still be in use, so nothing removes that key by
itself: the Identity page marks its row until it is removed, and its Remove asks
first. On that computer the earlier key no longer counts among the computers that
hold the person key, since a reset store or damaged data loses it for good, so the
page says when this computer alone holds it. The desktop picks the key
store once the app is ready, because the operating system's store reports itself
unavailable before then.

Before a recovery writes anything, the computer holds the key that the typed words
make against the person its `state.json` names. When it has no state that reads, it
holds the key against the open workspace's folder: the typed key should have a
record there, or the folder should hold no identity. When they disagree it writes
nothing and shows both keys, because one wrong word still makes a valid sheet about
once in 256 slips. It goes on only at its person's second word, and then starts as
the typed identity with nothing kept of the other.

A key store that refused once is asked again each time the Identity page asks for
the state, and never by the timer.

## What the folder tells its readers

The folder's documents are public material, and whoever can read the workspace
folder reads them: the person's public key, each computer's name and system, when
each was approved and removed, and which computers hold the person key. Until
phase 4 a workspace folder is one person's. A folder shared with other people
tells each of them all of this about every person who opens it with an identity.
Which workspace carries a person's devices, and which of these facts it carries,
is decided with sharing, in phase 4.

## Not yet

- The published block, the publishing grant, a change's envelope and the profile
  card are written down in [signed-block.md](signed-block.md), and they use the
  rules above. An instance stores what is published and receives removals as a
  further carrier, and it refuses a signature of a removed device by calling the
  same check ([instance-api.md](instance-api.md)). Nothing in Aleph's apps
  publishes yet.
- The phone holds no key. It reads and writes the documents above through the
  folder and signs nothing until phase 4.
