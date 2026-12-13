"""Offline consent checks for the agent skill."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "skills/checkleaked/scripts/checkleaked.py"
spec = importlib.util.spec_from_file_location("checkleaked", script)
skill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(skill)


def run(*flags):
    args = skill.build_parser().parse_args(["history-settings", *flags])
    return args.fn(args)


class HistorySettings(unittest.TestCase):
    def test_read_only_by_default(self):
        with patch.object(skill, "request", return_value={"save_history": False}) as request:
            self.assertEqual(run(), {"save_history": False})
            request.assert_called_once_with("GET", "/search_settings")

    def test_explicit_preference(self):
        for enabled in (True, False):
            with patch.object(skill, "request", return_value={"save_history": enabled}) as request:
                value = run("--save-history", str(enabled).lower())
                self.assertIs(value["save_history"], enabled)
                request.assert_called_once_with("POST", "/search_settings", body={"save_history": enabled})

    def test_unconfirmed_change(self):
        for response in (None, {}, {"save_history": "false"}, {"save_history": True}):
            with patch.object(skill, "request", return_value=response), self.assertRaises(skill.ApiError):
                run("--save-history", "false")


if __name__ == "__main__":
    unittest.main()
