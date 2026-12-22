import unittest

from county_maps import verdict

GOOD = {
    "inside_county_pct": 100.0, "parcels": 1010, "statewide_parcels": 1000, "with_owner_pct": 99.0, "statewide_with_owner_pct": 99.5,
    "missed_sales_pct": 12.0, "owner_differs_pct": 11.0, "newest_deed": "2026-01-05", "statewide_newest_deed": "2024-01-04",
}


class Verdict(unittest.TestCase):
    def test_newer_maps_are_used(self):
        self.assertEqual(verdict(GOOD), "")
        self.assertEqual(verdict(GOOD | {"newest_deed": ""}), "")  # some counties leave dates out

    def test_others_are_left_out(self):
        for change in (
            {"inside_county_pct": 40.0}, {"parcels": 300}, {"with_owner_pct": 60.0}, {"owner_differs_pct": 0.4},
            {"missed_sales_pct": 79.8, "newest_deed": ""}, {"newest_deed": "2023-06-01"},
        ):
            with self.subTest(change):
                self.assertNotEqual(verdict(GOOD | change), "")


if __name__ == "__main__":
    unittest.main()
