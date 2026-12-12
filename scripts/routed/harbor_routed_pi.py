"""Harbor 0.28.0 agent adapter for Copperline Routed Harness (`Best` configuration).

Subclasses Harbor's built-in `Pi` agent so Harbor installs the pinned Pi package
(`@earendil-works/pi-coding-agent@1.8.0`), uploads the plugin (`package.json`, `src/`, `policy/`) into
the container, registers `@firaolgosa/pi-routed-harness`, forwards provider keys,
and writes JSONL decision traces + receipts under `/logs/agent/routed-traces/`
where Harbor downloads them alongside `pi.txt` and `trajectory.json`.
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from typing import override

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

_REMOTE_ROOT = "/tmp/harbor-pi-routed"


class RoutedPiAgent(Pi):
    """Harbor `Pi` agent preloaded with `@firaolgosa/pi-routed-harness`."""

    @staticmethod
    @override
    def name() -> str:
        return "pi-routed-harness"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        repo_root = Path(__file__).resolve().parents[2]
        # The plugin is the repository root: upload only what Pi loads (package.json,
        # src/, policy/), never runs/, traces/ or .venv-harbor/.
        await environment.upload_file(repo_root / "package.json", f"{_REMOTE_ROOT}/plugin/package.json")
        await environment.upload_dir(repo_root / "src", f"{_REMOTE_ROOT}/plugin/src")
        await environment.upload_dir(repo_root / "policy", f"{_REMOTE_ROOT}/plugin/policy")
        await environment.upload_dir(repo_root / "policy", f"{_REMOTE_ROOT}/policy")

        settings_json = json.dumps({"packages": [f"{_REMOTE_ROOT}/plugin"]}, indent=2) + "\n"
        encoded = settings_json.replace("'", "'\"'\"'")
        await self.exec_as_agent(
            environment,
            command=(
                "mkdir -p $HOME/.pi/agent /tmp/harbor-pi-agent && "
                f"printf '%s' '{encoded}' > $HOME/.pi/agent/settings.json && "
                f"printf '%s' '{encoded}' > /tmp/harbor-pi-agent/settings.json && "
                ". ~/.nvm/nvm.sh && "
                "pi --version"
            ),
        )

    @override
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        self._extra_env.setdefault("PI_ROUTER_POLICY", f"{_REMOTE_ROOT}/policy/policy.yaml")
        self._extra_env.setdefault("PI_ROUTER_TRACE_DIR", f"{self.environment_logs_dir}/routed-traces")
        for key in ("OPENROUTER_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "PI_ROUTER_ENGINE", "PI_ROUTER_STRONG_MODEL", "PI_ROUTER_CHEAP_MODEL"):
            if key not in self._extra_env and os.environ.get(key):
                self._extra_env[key] = os.environ[key]

        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {shlex.quote(str(self.environment_logs_dir / 'routed-traces'))}",
        )
        await super().run(instruction, environment, context)
