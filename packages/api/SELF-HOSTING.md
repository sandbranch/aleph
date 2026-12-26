# Running your own instance

An instance is the server that keeps what people publish from Aleph. It stores each published node as a signed block, serves it at its address as a web page and as JSON, and gives names to the keys that publish. It never signs anything itself. Everything it serves is public, and its API lists everything an author has published. The Aleph app can't publish to an instance yet, so for now only a program that speaks the API can use one.

The instance is one program with one database file, which makes a small server with a local disk enough to run it. It's under the GNU Affero General Public License, version 3 or later (see [LICENSE](LICENSE)).

## Running it with Docker

You need Docker with Compose, a domain that points at the server, and a proxy in front that handles TLS.

1. Clone the repository and go to its root folder.
2. Copy `.env.example` to `.env`.
3. In `.env`, set `ALEPH_PUBLIC_ORIGIN` to the address people will reach the instance at, such as `https://aleph.example`. If you've changed the code, set `ALEPH_SOURCE_URL` to where your version is offered.
4. Under `ALEPH_REGISTRATION_KEYS`, list the keys that may take a name.
5. Run `docker compose up -d --build`.

The instance listens on `127.0.0.1:3001`, so only the server itself and your proxy can reach it. `curl http://127.0.0.1:3001/v1/instance` answers its domain, its limits and the address of its source. Its log is in `docker compose logs instance`, with one line for each request that says the method, the route, the status and the time it took.

The instance refuses to start without `ALEPH_PUBLIC_ORIGIN`. It also refuses without `ALEPH_DATA_DIR` or `ALEPH_SOURCE_URL`, and when a variable holds a value it can't use. It writes one message to the log that names every variable that is wrong.

## TLS

The instance speaks plain HTTP, so TLS comes from a proxy in front of it. With [Caddy](https://caddyserver.com), which gets and renews the certificate by itself, this is the whole configuration:

```
aleph.example {
	reverse_proxy 127.0.0.1:3001
}
```

If your proxy limits the size of a request, it has to allow at least `ALEPH_MAX_REQUEST_BYTES`. The instance has no rate limit of its own, so set one at the proxy before you open registration to anyone.

## Variables

A variable set to nothing counts as not set. With Compose, `docker-compose.yml` fixes `PORT`, `HOST` and `ALEPH_DATA_DIR` for the inside of the container, so changing those three in `.env` has no effect there.

| Variable                        | Default                                                                                                                                    | What it does                                                                                                                                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALEPH_PUBLIC_ORIGIN`           | none, required                                                                                                                             | The address people reach the instance at: a scheme and a host with no path. It must be `https` unless the host is `localhost` or `127.0.0.1`. The host is the instance's domain. Choose it before anyone takes a name, because each name is claimed for this domain. |
| `ALEPH_DATA_DIR`                | none, required                                                                                                                             | The folder that holds the database, `instance.db`.                                                                                                                                                                                                                   |
| `ALEPH_SOURCE_URL`              | none, required                                                                                                                             | Where the source of the running code is offered, which section 13 of the licence asks of a service. The instance tells it to anyone who asks.                                                                                                                        |
| `PORT`                          | `3001`                                                                                                                                     | The port the instance listens on.                                                                                                                                                                                                                                    |
| `HOST`                          | `127.0.0.1`                                                                                                                                | The interface it listens on. The container sets `0.0.0.0`.                                                                                                                                                                                                           |
| `ALEPH_REGISTRATION`            | `listed`                                                                                                                                   | Who may take a first name. With `listed`, only the keys in `ALEPH_REGISTRATION_KEYS` may. With `open`, anyone may, which makes the instance a public hosting service that you have to look after.                                                                    |
| `ALEPH_REGISTRATION_KEYS`       | empty                                                                                                                                      | The keys that may take a first name under `listed`, separated by commas. A key is 64 lowercase hexadecimal characters.                                                                                                                                               |
| `ALEPH_RESERVED_NAMES`          | `abuse,admin,administrator,aleph,help,hostmaster,info,instance,moderator,official,postmaster,root,security,staff,support,system,webmaster` | Names nobody may take, separated by commas. Setting the variable replaces the whole list.                                                                                                                                                                            |
| `ALEPH_MAX_BLOCK_BYTES`         | `1048576` (1 MiB)                                                                                                                          | The largest signed document the instance stores, such as a block or a profile card.                                                                                                                                                                                  |
| `ALEPH_MAX_REQUEST_BYTES`       | `8388608` (8 MiB)                                                                                                                          | The largest body of a request.                                                                                                                                                                                                                                       |
| `ALEPH_MAX_BLOCKS_PER_AUTHOR`   | `100000`                                                                                                                                   | How many addresses one author may use. An unpublished block keeps its address.                                                                                                                                                                                       |
| `ALEPH_MAX_BYTES_PER_AUTHOR`    | `536870912` (512 MiB)                                                                                                                      | How many bytes the instance stores for one author. Removals of devices don't count.                                                                                                                                                                                  |
| `ALEPH_MAX_NAMES_PER_AUTHOR`    | `5`                                                                                                                                        | How many names one author may hold, counting former ones.                                                                                                                                                                                                            |
| `ALEPH_MAX_ITEMS_PER_WRITE`     | `1000`                                                                                                                                     | How many blocks one request may publish or unpublish. The instance refuses to start above 1,000.                                                                                                                                                                     |
| `ALEPH_MAX_REMOVALS_PER_PERSON` | `100`                                                                                                                                      | How many removed devices one person may report to the instance.                                                                                                                                                                                                      |

If you lower a limit below what an author already holds, that author can still unpublish and leave.

## Where the data lives

The data folder must be on a local disk. Never put it on a network share, in a synced folder or in an Aleph workspace, because SQLite's file locks aren't safe on the first two and a sync could copy the database while the instance writes to it. The instance refuses to start when the folder, or a folder above it, holds a `home.org`, which is how it recognises a workspace.

With Compose, the folder is `/data` inside the container and a volume called `instance_data` outside it. Docker puts the name of the clone's folder in front, so in a folder called `aleph` the volume is `aleph_instance_data`.

## Backing it up

There are two ways to get a sound copy. A plain copy of a running instance's file can hold a half-written state, so use one of these.

**Stop the instance and copy the file.**

```
docker compose stop instance
docker compose cp instance:/data/instance.db ./instance.db
docker compose start instance
```

**Use SQLite's `.backup` command while the instance runs.** It needs the `sqlite3` program on the server, and it reads the file inside the volume, which usually takes `sudo`.

```
sudo sqlite3 "$(docker volume inspect -f '{{ .Mountpoint }}' aleph_instance_data)/instance.db" ".backup instance-backup.db"
```

To restore a copy, stop the instance and put the copy back as `instance.db` in the data folder. Remove any `instance.db-wal` and `instance.db-shm` beside it, and make sure the container's user (`node`, id 1000) can write the file.

## Updating

Take a backup first, because the new version may change the database and an older version can't read it afterwards. Then run these at the repository's root. Requests fail for a few seconds while the instance restarts.

```
git pull
docker compose up -d --build
```

## Running it without Docker

You need Node 24 or later and pnpm 9. At the repository's root, these commands install what the instance needs, bundle it into one file and start it:

```
pnpm install --frozen-lockfile --filter @aleph/api... --ignore-scripts
pnpm --dir packages/api bundle
node packages/api/dist/instance.mjs
```

The instance reads its variables from the environment and opens no `.env` file itself, so set them in whatever starts it.
