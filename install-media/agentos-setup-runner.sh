#!/usr/bin/env bash
set -Eeuo pipefail
# Never source data from the web service or write into its directory as root.
# Systemd also starts this at boot to resume interrupted plans.
exec 9>/run/agentos-setup.lock
flock -n 9 || exit 0
plan() {
  runuser -u agentos -- /usr/bin/python3 -I - "$@" <<'PY'
import datetime, json, os, pathlib, sys, tempfile
path = pathlib.Path('/var/lib/agentos/setup.json')
if not path.exists():
    sys.exit(0)
data = json.loads(path.read_text())
if not sys.argv[1:]:
    if data.get('status') not in ('queued', 'running'):
        sys.exit(0)
    allowed = {'git','nodejs','python','build-essential','ollama','aider'}
    if data['os'] not in ('ubuntu','kali','omarchy') or not set(data['agents']) <= allowed:
        sys.exit('Invalid plan')
    print('start', *data['agents'])
else:
    status, step = sys.argv[1:]
    data.update(status=status, step=step, error=None,
                updatedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
    with tempfile.NamedTemporaryFile('w',dir=path.parent,delete=False) as f:
        json.dump(data,f,indent=2)
    os.replace(f.name,path)
PY
}
selected=$(plan)
[[ -n "$selected" ]] || exit 0
trap 'plan failed "Command failed (exit $?). Check journalctl -u agentos-setup."' ERR
has() { [[ " $selected " == *" $1 "* ]]; }
plan running "Installing selected packages"
export DEBIAN_FRONTEND=noninteractive
packages=(ca-certificates)
if has git; then packages+=(git openssh-client); fi
if has nodejs; then packages+=(nodejs npm); fi
if has python; then packages+=(python3 python3-venv python3-pip); fi
if has build-essential; then packages+=(build-essential cmake pkg-config ripgrep jq unzip zip tmux); fi
if has aider; then packages+=(pipx); fi
apt-get update
apt-get install -y "${packages[@]}"
if has ollama; then
  plan running "Checking the operator-installed Ollama runtime"
  # Never fetch a shell installer as root from a network request.
  if ! command -v ollama >/dev/null; then
    plan blocked "Install Ollama from a verified distribution on the host, then retry or deselect Ollama."
    exit 0
  fi
  systemctl enable --now ollama.service
  plan running "Pulling the local coding model"
  timeout 900 ollama pull qwen2.5-coder:1.5b
fi
if has aider; then
  plan running "Installing Aider for pinode"
  runuser -u pinode -- pipx install --include-deps --force aider-chat
fi
plan completed "Tools ready. Configure agent definitions separately in Admin."
