import json
import os
import urllib.request
from typing import Any, Dict, List, Optional

try:
    from src.llm_lib.model_factory import ModelFactory
    from src.model_helpers import ModelHelpers
except ImportError:
    class ModelFactory:  # type: ignore[no-redef]
        def __init__(self) -> None:
            self.model_types: Dict[str, Any] = {}

    class ModelHelpers:  # type: ignore[no-redef]
        def create_system_prompt(self, base_context=None, schema=None, category=None):
            return base_context or "You are a helpful assistant."

        def parse_model_response(self, content, files=None, expected_single_file=False):
            return content


SOLUTION_MARKERS = (
    "_with_solutions",
    "GOLDEN_SOLUTION",
    "BEGIN_SOLUTION",
    "/code/golden/",
    "/* SOLUTION */",
    "// SOLUTION",
)


def assert_no_solution_markers(text: str) -> None:
    """Refuse prompts that contain known solution or golden-patch markers."""
    for marker in SOLUTION_MARKERS:
        if marker in text:
            raise ValueError(f"Refusing prompt containing solution marker: {marker}")


def load_server_config_from_env(env: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    src = os.environ if env is None else env
    base_url = src.get("CVDP_SERVER_BASE_URL", "http://localhost:11434/v1").rstrip("/")
    model = src.get("CVDP_SERVER_MODEL", "")
    max_tokens_raw = src.get("CVDP_SERVER_MAX_TOKENS")
    timeout_raw = src.get("CVDP_SERVER_TIMEOUT", "300")
    temp_raw = src.get("CVDP_SERVER_TEMPERATURE")
    extra_raw = src.get("CVDP_SERVER_EXTRA_JSON")

    cfg: Dict[str, Any] = {
        "base_url": base_url,
        "model": model,
        "api_key": src.get("CVDP_SERVER_API_KEY", "lm-studio"),
        "timeout": int(timeout_raw) if timeout_raw else 300,
    }
    if max_tokens_raw:
        cfg["max_tokens"] = int(max_tokens_raw)
    if temp_raw is not None and temp_raw != "":
        cfg["temperature"] = float(temp_raw)
    if extra_raw:
        cfg["extra"] = json.loads(extra_raw)
    return cfg


def build_chat_request(
    messages: List[Dict[str, str]],
    server_cfg: Dict[str, Any],
    model_override: Optional[str] = None,
) -> Dict[str, Any]:
    payload: Dict[str, Any] = {}
    if isinstance(server_cfg.get("extra"), dict):
        payload.update(server_cfg["extra"])
    payload["model"] = model_override or server_cfg["model"]
    payload["messages"] = messages
    if "max_tokens" in server_cfg and server_cfg["max_tokens"] is not None:
        payload["max_tokens"] = server_cfg["max_tokens"]
    if "temperature" in server_cfg and server_cfg["temperature"] is not None:
        payload["temperature"] = server_cfg["temperature"]
    return payload


class OpenAICompatInstance:
    def __init__(self, context: str = "You are a helpful assistant.", key: Optional[str] = None, model: Optional[str] = None):
        self.cfg = load_server_config_from_env()
        self.context = context
        self.model = model or self.cfg["model"]
        self.api_key = key or self.cfg["api_key"]
        self.debug = False

    @property
    def requires_evaluation(self) -> bool:
        return True

    def set_debug(self, debug: bool = True) -> None:
        self.debug = debug

    def prompt(
        self,
        prompt: str,
        schema: Optional[str] = None,
        prompt_log: str = "",
        files: Optional[list] = None,
        timeout: int = 60,
        category: Optional[int] = None,
    ) -> Any:
        assert_no_solution_markers(prompt)
        helper = ModelHelpers()
        system_prompt = helper.create_system_prompt(self.context, schema, category)
        assert_no_solution_markers(system_prompt)

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt.strip()},
        ]
        payload = build_chat_request(messages, self.cfg, model_override=self.model)
        eff_timeout = self.cfg.get("timeout") or timeout

        if prompt_log:
            os.makedirs(os.path.dirname(prompt_log), exist_ok=True)
            with open(prompt_log, "w", encoding="utf-8") as f:
                f.write(system_prompt + "\n\n----------------------------------------\n" + prompt)

        req = urllib.request.Request(
            f"{self.cfg['base_url']}/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.api_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=eff_timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        content = data["choices"][0]["message"]["content"].strip()
        expected_single_file = bool(files and len(files) == 1 and schema is None)
        return helper.parse_model_response(content, files, expected_single_file)


class CustomModelFactory(ModelFactory):
    def __init__(self) -> None:
        super().__init__()

    def create_model(self, model_name: str, context: Any = None, key: Optional[str] = None, **kwargs: Any) -> Any:
        return OpenAICompatInstance(context=context or "You are a helpful assistant.", key=key, model=model_name)
