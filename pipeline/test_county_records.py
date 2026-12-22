import unittest

from county_records import newest, normalize, record_date, zipcode

TODAY = "2026-12-21"


class Dates(unittest.TestCase):
    def test_formats(self):
        for value, expected in {
            1165190400000: "2006-12-04", "11/16/2016": "2016-11-16", 20231213: "2023-12-13", "20231213": "2023-12-13",
            "2024-10-02T00:00:00Z": "2024-10-02", -1577923200000: "1920-01-01", 1165190400000.0: "2006-12-04",
        }.items():
            self.assertEqual(record_date(value, TODAY), expected, value)

    def test_nonsense_is_blank(self):
        # 1899-12-30 is how some databases store "no date"; others hold typos like the year 9201.
        for value in (None, "", " ", 0, "0", -2209161600000, 228181708800000, "13/45/2020", "2/30/2020", 1829865600000, "SEE DEED"):
            self.assertEqual(record_date(value, TODAY), "", value)

    def test_newest_ignores_stray_dates(self):
        self.assertEqual(newest(["2026-12-20"] + ["2026-05-01"] * 5 + [""]), "2026-05-01")
        self.assertEqual(newest(["2026-12-20"]), "")


class Records(unittest.TestCase):
    def test_usual_layout(self):
        r = normalize({
            "PARCEL_ID": "089E-30-161-01", "OWNERNAME": "JIGNA  INC", "ADDRESS1": "C/O SOMEONE", "ADDRESS2": "710 N GLOSTER", "ADDRESS3": " ,    00000",
            "CITY": "TUPELO", "STATE": "MS", "ZIP": "388040000", "SECTION": "3", "TOWNSHIP": "9S", "RANGE": "06E", "TOTAL_AC": 2.5,
            "DEED_BOOK": "2024", "DEED_PAGE": "01117", "DEED_DATE": 1727827200000, "LEGAL1": "LOT PT", "LEGAL2": "SE1/4", "SITUS_ADDR": "0  ",
        })
        self.assertEqual((r["owner"], r["addr1"], r["addr2"], r["city"]), ("JIGNA INC", "C/O SOMEONE", "710 N GLOSTER", "TUPELO, MS 38804"))
        self.assertEqual((r["site"], r["deed"], r["deed_date"], r["str"]), ("", "2024 - 01117", "2024-10-02", "S03 T09S R06E"))
        self.assertEqual((r["tax_acres"], r["legal"]), (2.5, "LOT PT SE1/4"))

    def test_other_layouts(self):
        pike = normalize({"parcel_number": "901402F", "owner_name": "A", "name": "A", "zipcode": "396417152", "city": "JAYESS", "state": "MS", "range": 9,
                          "township": 4, "tr_section": 21, "prop_street": "C D RAYBORN RD", "prop_add_num": 1173, "deeded_ac": 14.44, "sale_date": -2208988800000})
        self.assertEqual((pike["str"], pike["site"], pike["city"], pike["deed_date"]), ("S21 T04 R09", "1173 C D RAYBORN RD", "JAYESS, MS 39641-7152", ""))
        carroll = normalize({"LAND_OWNER_NAME": "B", "MAILING_ADDRESS": "2266 CR 93 MCCARLEY MS 38943", "S_T_R": "19-21-05", "DEED_DATE": "11/16/2016"})
        self.assertEqual((carroll["owner"], carroll["addr1"], carroll["str"]), ("B", "2266 CR 93 MCCARLEY MS 38943", "S19 T21 R05"))
        self.assertEqual(normalize({"SECTION": "7", "TOWNSHIP": "T6N", "RANGE": "R3W"})["str"], "S07 T06N R03W")
        self.assertEqual(normalize({})["owner"], "")

    def test_zip(self):
        self.assertEqual([zipcode(v) for v in ("39074", 39074.0, "390740123", "00000", None)], ["39074", "39074", "39074-0123", "", ""])


if __name__ == "__main__":
    unittest.main()
