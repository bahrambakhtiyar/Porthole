"""The README credits Claude in one line, under How it works."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
README = ROOT / "README.md"
CREDIT = "Porthole is built by Bahram Bakhtiyar with help from Claude, Anthropic's AI."


def section(text: str, heading: str) -> str:
    start = text.index(f"\n## {heading}\n")
    return text[start : text.index("\n## ", start + 1)]


class CreditTest(unittest.TestCase):
    def test_one_line_under_how_it_works(self):
        text = README.read_text(encoding="utf-8")
        self.assertIn(f"\n{CREDIT}\n", section(text, "How it works"))
        self.assertEqual(text.count("Claude"), 1)


if __name__ == "__main__":
    unittest.main()
