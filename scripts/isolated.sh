#!/usr/bin/env bash
# Runs a command and everything it starts (Node, curl, psql, local servers) without any network.
#
#   scripts/isolated.sh <command> [arguments]
#
# The Jest guard covers only Jest itself. Here the kernel does it: the command gets its own network
# namespace with nothing but an empty loopback. Servers started inside reach each other on 127.0.0.1;
# the proxy, databases and servers outside do not exist for them. No key of the surroundings is passed on,
# and /run is empty, because a socket file there (docker.sock) would be a way around the network.
#
# Needs Linux, and root or sudo. Without isolation nothing runs.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" != --inside ]]; then
  [[ $# -gt 0 ]] || { echo "Usage: scripts/isolated.sh <command> [arguments]" >&2; exit 2; }
  [[ "$(uname)" == Linux ]] || { echo "Isolation needs Linux; nothing was run." >&2; exit 3; }
  root=(); [[ $(id -u) == 0 ]] || root=(sudo -n)
  exec "${root[@]}" unshare --net --mount --pid --fork --kill-child --mount-proc \
    env -i PATH="$PATH" ISOLATED_HOST_NET="$(readlink /proc/self/ns/net)" ISOLATED_USER="$(id -un)" \
    bash "$here/isolated.sh" --inside "$@"
fi
shift

fail() { echo "Not isolated ($1); nothing was run." >&2; exit 3; }
[[ "$(readlink /proc/self/ns/net)" != "${ISOLATED_HOST_NET:-}" ]] || fail "same network"
mount -t tmpfs tmpfs /run
if command -v ip >/dev/null; then ip link set lo up; else
  python3 -c 'import fcntl,socket,struct; fcntl.ioctl(socket.socket(socket.AF_INET, socket.SOCK_DGRAM), 0x8914, struct.pack("16sh", b"lo", 0x41))'
fi
# Proof, every time: one interface, no route, and a connection to the outside fails at once
[[ "$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ')" == lo ]] || fail "more than loopback"
[[ -z "$(tail -n +2 /proc/net/route)" ]] || fail "a route exists"
if timeout 3 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null; then fail "the outside answers"; fi

temporary="$(mktemp -d)"
chmod 755 "$temporary"; mkdir "$temporary/home"
user="$ISOLATED_USER"
[[ "$user" == root ]] || chown "$user" "$temporary/home"
trap 'rm -rf "$temporary"' EXIT
clean=(env -i PATH="$PATH" HOME="$temporary/home" TMPDIR="$temporary/home" TZ=UTC LANG=C.UTF-8 CI=true NODE_ENV=test LIFTGO_ISOLATED=1)
if [[ "$user" == root || "${1:-}" == --root ]]; then
  [[ "${1:-}" != --root ]] || shift
  "${clean[@]}" "$@"
else
  # The command gets no rights that could leave the namespace
  setpriv --reuid "$user" --regid "$(id -g "$user")" --init-groups --no-new-privs "${clean[@]}" "$@"
fi
