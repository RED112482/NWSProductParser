import unittest
from datetime import date
from app import signatures, matches_author, split_products

class ParserTests(unittest.TestCase):
    def test_credits(self):
        text = "Discussion mentions Smith.\n$$\nNEAR TERM...Jones\nAVIATION...Smith/Lee"
        self.assertEqual(signatures(text), [("NEAR TERM","Jones"),("AVIATION","Smith/Lee")])
        self.assertTrue(matches_author("Smith/Lee", ["smith"]))
        self.assertFalse(matches_author("Smithson", ["Smith"]))
    def test_split(self):
        text = "FXUS64 KMOB 010600\nAFDMOB\nExample\n$$\nAVIATION...Smith\nFXUS64 KMOB 020600\nAFDMOB\nExample 2"
        rows = list(split_products(text,"AFDMOB",date(2025,1,1),date(2025,1,3)))
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[0][0],"2025-01-01T06:00:00+00:00")

if __name__ == "__main__":
    unittest.main()
