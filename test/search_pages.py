"""Offline checks of the search command: page and date order."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "skills/checkleaked/scripts/checkleaked.py"
spec = importlib.util.spec_from_file_location("checkleaked", script)
skill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(skill)


def asked(*flags):
    args = skill.build_parser().parse_args(["search", "example.com", "--type", "domain", *flags])
    with patch.object(skill, "request", return_value={}) as request:
        args.fn(args)
    query = request.call_args.kwargs["query"]
    return {k: v for k, v in query.items() if v is not None}


class SearchPages(unittest.TestCase):
    def test_plain_search_is_unchanged(self):
        self.assertEqual(asked(), {"check": "example.com", "type": "domain"})

    def test_page_and_order(self):
        self.assertEqual(asked("--page", "2", "--order", "desc"),
                         {"check": "example.com", "type": "domain", "page": 2, "order": "desc"})


if __name__ == "__main__":
    unittest.main()
