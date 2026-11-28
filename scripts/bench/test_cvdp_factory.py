import unittest
from cvdp_factory import (
    CustomModelFactory,
    assert_no_solution_markers,
    build_chat_request,
    load_server_config_from_env,
)


class TestCvdpFactory(unittest.TestCase):
    def test_request_building_from_env(self) -> None:
        env = {
            "CVDP_SERVER_BASE_URL": "http://10.0.0.5:1234/v1/",
            "CVDP_SERVER_MODEL": "qwen-27b",
            "CVDP_SERVER_MAX_TOKENS": "16384",
            "CVDP_SERVER_TIMEOUT": "300",
            "CVDP_SERVER_TEMPERATURE": "0.2",
            "CVDP_SERVER_EXTRA_JSON": '{"reasoning_effort": "medium"}',
        }
        cfg = load_server_config_from_env(env)
        self.assertEqual(cfg["base_url"], "http://10.0.0.5:1234/v1")
        self.assertEqual(cfg["model"], "qwen-27b")
        self.assertEqual(cfg["max_tokens"], 16384)
        self.assertEqual(cfg["timeout"], 300)
        self.assertEqual(cfg["temperature"], 0.2)

        req = build_chat_request([{"role": "user", "content": "Design a mux."}], cfg)
        self.assertEqual(req["model"], "qwen-27b")
        self.assertEqual(req["max_tokens"], 16384)
        self.assertEqual(req["temperature"], 0.2)
        self.assertEqual(req["reasoning_effort"], "medium")
        self.assertEqual(req["messages"][0]["content"], "Design a mux.")

    def test_refuses_solution_markers(self) -> None:
        assert_no_solution_markers("Implement a 4-bit counter in Verilog.")
        for marker in ("_with_solutions", "GOLDEN_SOLUTION", "BEGIN_SOLUTION", "/code/golden/"):
            with self.assertRaises(ValueError):
                assert_no_solution_markers(f"Here is the context: {marker}")

    def test_factory_creates_instance(self) -> None:
        factory = CustomModelFactory()
        inst = factory.create_model("test-model")
        self.assertEqual(inst.model, "test-model")
        with self.assertRaises(ValueError):
            inst.prompt("Leak GOLDEN_SOLUTION")


if __name__ == "__main__":
    unittest.main()
