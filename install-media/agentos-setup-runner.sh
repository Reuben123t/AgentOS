#!/usr/bin/env bash
set -euo pipefail

PLAN="${AGENTOS_SETUP_PLAN:-/var/lib/agentos/setup.json}"
ENV=/etc/agentos/server.env
LOCK=/var/lib/agentos/setup.lock
CONFIG=/var/lib/agentos/agentos.json

[[ -f "$PLAN" ]] || exit 0
current_status="$(python3 - "$PLAN" <<'PY'
import json,sys
print(json.load(open(sys.argv[1])).get("status", "queued"))
PY
)"
[[ "$current_status" != "completed" ]] || exit 0
exec 9>"$LOCK"
flock -n 9 || exit 0

set_plan() { python3 - "$PLAN" "$1" <<'PY'
import json,sys
p,step=sys.argv[1:]; d=json.load(open(p)); d["step"]=step; json.dump(d,open(p,"w"),indent=2)
PY
}
read_plan() { python3 - "$PLAN" "$1" <<'PY'
import json,sys
d=json.load(open(sys.argv[1])); v=d.get(sys.argv[2],""); print(v if isinstance(v,str) else " ".join(v))
PY
}
fail_plan() { python3 - "$PLAN" "$1" <<'PY'
import json,sys
p,error=sys.argv[1:]; d=json.load(open(p)); d.update(status="failed",step="Setup stopped",error=error); json.dump(d,open(p,"w"),indent=2)
PY
}
trap 'fail_plan "$PLAN" "Command failed with exit code $?. Check the device logs."' ERR

python3 - "$PLAN" <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p)); d.update(status="running",step="Preparing AgentOS essentials",error=None); json.dump(d,open(p,"w"),indent=2)
PY
source "$ENV" 2>/dev/null || true
OS=$(read_plan os)
AGENTS=$(read_plan agents)

set_plan "Installing networking and development essentials"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git openssh-client nodejs npm python3 python3-venv python3-pip pipx build-essential cmake pkg-config ripgrep jq unzip zip tmux avahi-daemon network-manager
systemctl enable --now avahi-daemon.service || true

set_plan "Configuring the selected ${OS} profile"
install -d -m 0755 /var/lib/agentos/downloads
printf '{"target":"%s","architecture":"%s","preparedAt":"%s","note":"This profile is prepared in place; flash a matching official image to replace the operating system."}\n' "$OS" "$(dpkg --print-architecture 2>/dev/null || uname -m)" "$(date -Is)" > /var/lib/agentos/os-profile.json

if [[ " $AGENTS " == *" ollama "* ]]; then
  set_plan "Installing Ollama local AI runtime"
  if ! command -v ollama >/dev/null 2>&1; then curl -fsSL https://ollama.com/install.sh | sh; fi
  systemctl enable --now ollama.service || true
  if [[ "${AGENTOS_PULL_MODEL:-1}" == "1" ]]; then timeout "${AGENTOS_MODEL_TIMEOUT:-900}" ollama pull "${AGENTOS_MODEL:-qwen2.5-coder:1.5b}" || true; fi
fi
if [[ " $AGENTS " == *" aider "* ]]; then
  set_plan "Installing Aider coding agent"
  pipx install --include-deps aider-chat 2>/dev/null || pipx upgrade aider-chat 2>/dev/null || true
fi

set_plan "Registering AgentOS coding agents"
python3 - "$CONFIG" "$AGENTS" <<'PY'
import json,os,sys
path,selected=sys.argv[1:]
try: data=json.load(open(path))
except Exception: data={"vms":[],"workspaces":[],"audit":[]}
names=set(selected.split()); agents=[]
if "ollama" in names: agents.append({"id":"local-coder","label":"Local coding agent","provider":"ollama","model":os.getenv("AGENTOS_MODEL","qwen2.5-coder:1.5b"),"enabled":True,"capabilities":["code","review","tests"],"concurrency":1})
if "aider" in names: agents.append({"id":"aider","label":"Aider coding agent","provider":"custom","model":"aider-chat","enabled":True,"capabilities":["code","refactor","review"],"concurrency":1})
data["agents"]=agents
json.dump(data,open(path,"w"),indent=2)
PY
systemctl restart agentos-server.service || true
python3 - "$PLAN" <<'PY'
import json,sys
from datetime import datetime,timezone
p=sys.argv[1]; d=json.load(open(p)); d.update(status="completed",step="AgentOS is ready",completedAt=datetime.now(timezone.utc).isoformat(),error=None); json.dump(d,open(p,"w"),indent=2)
PY
