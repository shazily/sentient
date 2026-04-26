import unittest

from services.market_intent import detect_market_intent


class DetectMarketIntentTests(unittest.TestCase):
    def test_dollar_ticker(self) -> None:
        t, m = detect_market_intent("Thoughts on $NVDA today?")
        self.assertEqual(t, "NVDA")
        self.assertTrue(m)

    def test_analyse_verb(self) -> None:
        t, m = detect_market_intent("analyse AAPL for next week")
        self.assertEqual(t, "AAPL")
        self.assertTrue(m)

    def test_keyword_without_ticker(self) -> None:
        t, m = detect_market_intent("What is the current inflation outlook?")
        self.assertIsNone(t)
        self.assertTrue(m)


if __name__ == "__main__":
    unittest.main()
