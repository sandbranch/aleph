#!/bin/bash
# Gives a git worktree of this repo its dependencies with no install
# (docs/testing.md, Working in a worktree). Each package's node_modules
# becomes a folder of links into the main checkout's, with @aleph/* linked to
# the worktree's own packages, so a typecheck, a test and a build read the
# worktree's code. A plain link to the main checkout's node_modules would
# read the main checkout's @aleph packages through their relative links.
# A package that is new on main has to work before the main checkout runs
# `pnpm install`, so the @aleph links come from each package's own
# package.json, and a package with no node_modules in the main checkout gets
# one made of what it declares, found wherever the main checkout has it
# (2026-12-24: after the merge that added @aleph/identity, every worktree's
# typecheck failed with "Cannot find module").
#
#   bash packages/desktop/scripts/worktree-deps.sh     from anywhere in the worktree

set -e
W=$(git rev-parse --show-toplevel)
M=$(git worktree list --porcelain | awk '/^worktree /{ print $2; exit }')
if [ "$W" = "$M" ]; then
  echo "This is the main checkout: it has its own node_modules."
  exit 0
fi

# The loop over packages/* below reads from the worktree's root, wherever the
# script was run from (backlog #2015).
cd "$W"

# The names a package.json declares, in dependencies and devDependencies.
declared() {
  node -e 'const p = require(process.argv[1]);
    for (const n of Object.keys({ ...p.dependencies, ...p.devDependencies })) console.log(n)' "$1"
}

# "<name> <folder>" for each package of the worktree: the two can differ.
packages=$(node -e 'const fs = require("fs"), root = process.argv[1] + "/packages";
  for (const d of fs.readdirSync(root)) {
    const f = `${root}/${d}/package.json`;
    if (fs.existsSync(f)) console.log(require(f).name, d);
  }' "$W")

# link_aleph <node_modules> <@aleph/name>: links the worktree's package of
# that name; fails when the worktree has none.
link_aleph() {
  folder=$(awk -v n="$2" '$1 == n { print $2 }' <<<"$packages")
  [ -n "$folder" ] || return 1
  mkdir -p "$1/@aleph"
  [ -L "$1/$2" ] || ln -s "$W/packages/$folder" "$1/$2"
}

# link_found <node_modules> <name> <package.json>: for a package new on main,
# links the name from the first node_modules of the main checkout that has it,
# root first, with the commands it brings. pnpm's commands are shell scripts
# that find their package beside their own .bin folder, so a link to one runs
# the package linked here. A package that only another's dependencies bring is
# in pnpm's store alone, so it is linked from there, at the version the
# package.json declares or else the newest (2026-12-26: `ws`, which the relay
# declares and the main checkout held only for the desktop's test tools).
# Fails when neither has it.
link_found() {
  for from in "$M/node_modules" "$M"/packages/*/node_modules; do
    [ -e "$from/$2" ] || continue
    mkdir -p "$(dirname "$1/$2")"
    ln -s "$from/$2" "$1/$2"
    for bin in "$from"/.bin/*; do
      [ -e "$bin" ] && [ ! -e "$1/.bin/${bin##*/}" ] || continue
      grep -qF "\$basedir/../$2/" "$bin" && ln -s "$bin" "$1/.bin/${bin##*/}"
    done
    return 0
  done
  store="$M/node_modules/.pnpm/${2//\//+}"
  want=$(node -p 'const p = require(process.argv[1]); ({ ...p.dependencies, ...p.devDependencies })[process.argv[2]] ?? ""' "$3" "$2")
  found=""
  for dir in "$store@$want" "$store@${want}_"*; do
    [ -e "$dir/node_modules/$2" ] && found="$dir/node_modules/$2" && break
  done
  if [ -z "$found" ]; then
    newest=$(ls -d "$store@"* 2>/dev/null | sort -V -r | head -1)
    [ -n "$newest" ] && [ -e "$newest/node_modules/$2" ] && found="$newest/node_modules/$2"
  fi
  [ -n "$found" ] || return 1
  mkdir -p "$(dirname "$1/$2")"
  ln -s "$found" "$1/$2"
}

for d in . packages/*; do
  [ -f "$W/$d/package.json" ] || continue
  src="$M/$d/node_modules"
  dst="$W/$d/node_modules"
  names=$(declared "$W/$d/package.json")
  rm -rf "$dst"
  mkdir -p "$dst"
  missing=""
  if [ -d "$src" ]; then
    for e in "$src"/* "$src"/.bin "$src"/.pnpm "$src"/.modules.yaml; do
      [ -e "$e" ] || continue
      name=$(basename "$e")
      [ "$name" = "@aleph" ] || ln -s "$e" "$dst/$name"
    done
    # What the main checkout links under @aleph, declared or not.
    for p in "$src"/@aleph/*; do
      [ -L "$p" ] || continue
      link_aleph "$dst" "@aleph/${p##*/}" || true
    done
    for name in $names; do
      case $name in @aleph/*) link_aleph "$dst" "$name" || true ;; esac
    done
  else
    mkdir "$dst/.bin"
    for name in $names; do
      case $name in
        @aleph/*) link_aleph "$dst" "$name" || missing="$missing $name" ;;
        *) link_found "$dst" "$name" "$W/$d/package.json" || missing="$missing $name" ;;
      esac
    done
    echo "$d has no node_modules in the main checkout: made from its package.json.${missing:+ Not found anywhere:$missing}"
  fi
done
# What a build makes that git ignores (the Map's world, `pnpm package`'s
# map-world step, and the embedding model): linked, so a scratch build from
# the worktree ships them too.
git -C "$M" ls-files --others --ignored --exclude-standard packages/desktop/build | while read -r f; do
  [ -e "$W/$f" ] && continue
  mkdir -p "$(dirname "$W/$f")"
  # A hard link: an ordinary file to the build and to codesign, which
  # rejects a symbolic link inside the app; a copy across volumes.
  ln "$M/$f" "$W/$f" 2>/dev/null || cp "$M/$f" "$W/$f"
done
echo "Linked the main checkout's dependencies into $W, @aleph/* to its own packages, and the build's made files."
