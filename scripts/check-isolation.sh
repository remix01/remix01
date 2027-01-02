#!/usr/bin/env bash
# Proof that scripts/isolated.sh closes the network for every process, not only for Jest.
# A local server stands for the proxy that adds real credentials: it must be reachable from here and not from inside.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
directory="$(mktemp -d)"
trap 'kill "${proxy:-}" 2>/dev/null || true; rm -rf "$directory"' EXIT
node -e 'const s=require("http").createServer((q,r)=>{require("fs").appendFileSync(process.argv[1]+"/seen",q.url+"\n");r.end("ok")}).listen(0,"127.0.0.1",()=>require("fs").writeFileSync(process.argv[1]+"/port",String(s.address().port)))' "$directory" &
proxy=$!
for _ in $(seq 50); do [[ -s "$directory/port" ]] && break; sleep 0.1; done
address="http://127.0.0.1:$(cat "$directory/port")"

curl -fsS --noproxy '*' "$address/outside" >/dev/null
[[ "$(cat "$directory/seen")" == /outside ]] || { echo "The control request did not arrive, so this check proves nothing" >&2; exit 1; }

export SECRET_OF_THE_SURROUNDINGS=x STRIPE_SECRET_KEY=x
scripts/isolated.sh bash -c '
  address="$1"; failed=0
  closed() { if timeout 5 "${@:2}" >/dev/null 2>&1; then echo "NOT CLOSED: $1"; failed=1; else echo "closed: $1"; fi; }
  closed "curl to the proxy" curl -sS "$address/curl"
  closed "curl through the proxy" curl -sS -x "$address" http://api.stripe.com/
  closed "Node without the Jest guard" node -e "fetch(process.argv[1]).then(()=>process.exit(0),()=>process.exit(1))" "$address/node"
  closed "a process started by a process" bash -c "bash -c \"exec 3<>/dev/tcp/\${1#http://}\"" _ "${address/:${address##*:}//${address##*:}}"
  closed "name lookup" getent hosts api.stripe.com
  closed "an address outside" bash -c "exec 3<>/dev/tcp/1.1.1.1/443"
  closed "sockets of the system" bash -c "ls -A /run | grep ."
  closed "keys of the surroundings" bash -c "env | grep -E \"SECRET_OF|STRIPE|PROXY|proxy\""
  node -e "require(\"http\").createServer((q,r)=>r.end(\"ok\")).listen(8123,\"127.0.0.1\")" &
  for _ in $(seq 50); do curl -fsS http://127.0.0.1:8123/ >/dev/null 2>&1 && { echo "open: a local server inside"; exit $failed; }; sleep 0.1; done
  echo "The local server inside is not reachable"; exit 1
' _ "$address"
if curl -s --noproxy '*' -m 2 http://127.0.0.1:8123/ >/dev/null; then echo "The server inside outlived its command" >&2; exit 1; fi
[[ "$(cat "$directory/seen")" == /outside ]] || { echo "The proxy got a request from inside" >&2; exit 1; }
echo "OK: nothing leaves, and local servers work only inside."
